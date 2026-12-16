// screenstream: the eyes of computer use, kept open while a computer-use
// session runs, so a look is a read from memory instead of a new capture
// (Electron's capturer costs ~280 ms a picture whatever its size), and the wait
// after an action can be told when the screen moved and went still.
//
// The approach (ScreenCaptureKit stream, only complete frames carry new pixels,
// the change rectangle of each one, capture times on the system clock) follows
// Freefall's Capture.swift and FrameGate.swift (MIT License, Copyright (c) 2026
// Freefall contributors, https://github.com/walidboulanouar/freefall). This file
// is written for Superagent; no code of theirs is copied verbatim.
//
//   screenstream DISPLAY_ID WIDTH HEIGHT FPS
//
// One display, scaled to WIDTH x HEIGHT pixels, at most FPS frames a second,
// without the pointer. Frames stay in this process's memory and are never
// written to disk. On stdout, one JSON line per event (src/main/screen-stream.ts
// reads them):
//
//   {"ev":"ready","w":..,"h":..}
//   {"ev":"change","t":EPOCH_MS,"seq":N,"rects":[[x,y,w,h],..]}   pixels moved there
//     (not where Superagent's own window or the menu bar is on top, and not a caret)
//   {"ev":"excluded","gen":G}            every window of exclude request G is out
//                                        (older frames are forgotten)
//   {"ev":"frame","seq":N,"t":EPOCH_MS,"asOf":EPOCH_MS,"w":..,"h":..,"bytes":N}
//     followed by exactly N bytes: the newest picture, BGRA, rows packed. `t` is
//     when its pixels were on screen; `asOf` is the latest moment the stream had
//     seen nothing newer (so the picture is the screen as of then).
//   {"ev":"error","why":".."}                                then it exits
//
// On stdin, one command per line:
//   snap [EPOCH_MS]      the newest picture, as a "frame" event; with a time, at
//                        once when the stream has seen the screen as of then
//   exclude G ID[,ID..]  leave these window numbers out of every frame ("-": none);
//                        answered only when every one was found
//   own PID[,PID..]      changes on top of these processes' windows are not reported
//                        (the parent's always: Superagent's own windows)
//   quit
// It exits when stdin closes, so it never outlives the app.
//
// Like the helper that acts, it refuses to run unless Superagent itself started
// it (the parent is Superagent, or Electron from source, and owns a window): run
// from an agent's shell it would be a way to the screen outside the consent.
#import <CoreMedia/CoreMedia.h>
#import <CoreVideo/CoreVideo.h>
#import <Foundation/Foundation.h>
#import <ScreenCaptureKit/ScreenCaptureKit.h>
#import <Security/Security.h>
#include <libproc.h>
#include <limits.h>
#include <mach-o/dyld.h>
#include <mach/mach_time.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>

static dispatch_queue_t outq;  // every write to stdout, in order

static void emit_line(NSString *line) {
  NSData *d = [[line stringByAppendingString:@"\n"] dataUsingEncoding:NSUTF8StringEncoding];
  dispatch_async(outq, ^{
    fwrite(d.bytes, 1, d.length, stdout);
    fflush(stdout);
  });
}

static void fail(NSString *why) {
  NSString *esc = [[why stringByReplacingOccurrencesOfString:@"\\" withString:@"\\\\"]
      stringByReplacingOccurrencesOfString:@"\"" withString:@"\\\""];
  NSData *d = [[NSString stringWithFormat:@"{\"ev\":\"error\",\"why\":\"%@\"}\n", esc]
      dataUsingEncoding:NSUTF8StringEncoding];
  dispatch_sync(outq, ^{
    fwrite(d.bytes, 1, d.length, stdout);
    fflush(stdout);
  });
  exit(2);
}

/** The team that signed this binary, or nil (unsigned or ad hoc: a build from source). */
static NSString *team_of_code(SecStaticCodeRef code) {
  CFDictionaryRef info = NULL;
  if (SecCodeCopySigningInformation(code, kSecCSSigningInformation, &info) || !info) return nil;
  NSString *t = [((__bridge NSDictionary *)info)[(__bridge id)kSecCodeInfoTeamIdentifier] copy];
  CFRelease(info);
  return t.length ? t : nil;
}

static NSString *team_of_self(void) {
  SecCodeRef me = NULL;
  if (SecCodeCopySelf(kSecCSDefaultFlags, &me) || !me) return nil;
  SecStaticCodeRef st = NULL;
  NSString *t = nil;
  if (!SecCodeCopyStaticCode(me, kSecCSDefaultFlags, &st) && st) {
    // Only a signature that is valid counts.
    if (!SecStaticCodeCheckValidity(st, kSecCSDefaultFlags, NULL)) t = team_of_code(st);
    CFRelease(st);
  }
  CFRelease(me);
  return t;
}

static NSString *team_of_pid(pid_t pid) {
  NSDictionary *attrs = @{(__bridge id)kSecGuestAttributePid : @(pid)};
  SecCodeRef code = NULL;
  if (SecCodeCopyGuestWithAttributes(NULL, (__bridge CFDictionaryRef)attrs, kSecCSDefaultFlags, &code) || !code)
    return nil;
  NSString *t = nil;
  // The running process's signature must still be valid (not a patched binary).
  if (!SecCodeCheckValidity(code, kSecCSDefaultFlags, NULL)) {
    SecStaticCodeRef st = NULL;
    if (!SecCodeCopyStaticCode(code, kSecCSDefaultFlags, &st) && st) {
      t = team_of_code(st);
      CFRelease(st);
    }
  }
  CFRelease(code);
  return t;
}

// The same check as the acting helper's: the parent is in the same .app as this
// binary (or is Electron, from source) and owns a window. A signed helper asks
// more: the parent must carry the same team's valid signature.
static int from_superagent(void) {
  pid_t parent = getppid();
  char pp[PROC_PIDPATHINFO_MAXSIZE];
  if (proc_pidpath(parent, pp, sizeof pp) <= 0) return 0;
  char raw[PATH_MAX], me[PATH_MAX];
  uint32_t n = sizeof raw;
  if (_NSGetExecutablePath(raw, &n) || !realpath(raw, me)) return 0;
  int same = 0;
  char *app = strstr(me, ".app/");
  NSString *team = team_of_self();
  if (team) {
    // A signed build (the shipped app): the parent must be signed by the same team,
    // wherever either of them sits, so a copy taken out of the .app still only runs
    // under Superagent itself.
    same = [team isEqualToString:team_of_pid(parent) ?: @""];
  } else if (app) {
    size_t len = (size_t)(app - me) + 5;
    same = !strncmp(me, pp, len);
  } else {
    const char *base = strrchr(pp, '/');
    same = base && !strcmp(base + 1, "Electron");
  }
  if (!same) return 0;
  CFArrayRef list = CGWindowListCopyWindowInfo(kCGWindowListOptionAll, kCGNullWindowID);
  if (!list) return 0;
  int has = 0;
  for (CFIndex i = 0; i < CFArrayGetCount(list) && !has; i++) {
    CFDictionaryRef w = CFArrayGetValueAtIndex(list, i);
    int pid = 0;
    CFNumberRef num = CFDictionaryGetValue(w, kCGWindowOwnerPID);
    if (num) CFNumberGetValue(num, kCFNumberIntType, &pid);
    has = pid == parent;
  }
  CFRelease(list);
  return has;
}

static mach_timebase_info_data_t tb;

static double epoch_ms_now(void) { return [[NSDate date] timeIntervalSince1970] * 1000.0; }

/** A mach_absolute_time stamp as epoch milliseconds (the clock Date.now() reads). */
static double epoch_ms_of(uint64_t ticks) {
  uint64_t now = mach_absolute_time();
  double ago = now >= ticks ? (double)(now - ticks) * tb.numer / tb.denom / 1e6 : 0;
  return epoch_ms_now() - ago;
}

// --- whose change it is -------------------------------------------------------
// A change is attributed to the window that is on top where it happened, not to
// whatever window's rectangle it falls in: Superagent's big window behind the app
// being worked in must not swallow that app's changes.

static NSMutableSet<NSNumber *> *own_pids;  // Superagent's processes (the parent, and any given)
static NSLock *own_lock;

typedef struct {
  CGRect b;
  int pid;
  int layer;
  BOOL wholeDisplay;  // as large as the display it is on
} OnScreen;

static OnScreen *on_screen = NULL;
static CFIndex on_screen_n = 0;
static double on_screen_at = 0;

/** The windows on screen, front to back; read again at most every 150 ms. */
static void refresh_windows(double now) {
  if (now - on_screen_at < 150) return;
  on_screen_at = now;
  CFArrayRef list = CGWindowListCopyWindowInfo(
      kCGWindowListOptionOnScreenOnly | kCGWindowListExcludeDesktopElements, kCGNullWindowID);
  free(on_screen);
  on_screen = NULL;
  on_screen_n = 0;
  if (!list) return;
  CFIndex n = CFArrayGetCount(list);
  on_screen = calloc((size_t)MAX(1, n), sizeof(OnScreen));
  for (CFIndex i = 0; i < n; i++) {
    CFDictionaryRef w = CFArrayGetValueAtIndex(list, i);
    CGRect b;
    CFDictionaryRef bd = CFDictionaryGetValue(w, kCGWindowBounds);
    if (!bd || !CGRectMakeWithDictionaryRepresentation(bd, &b)) continue;
    double alpha = 1;
    CFNumberRef a = CFDictionaryGetValue(w, kCGWindowAlpha);
    if (a) CFNumberGetValue(a, kCFNumberDoubleType, &alpha);
    if (alpha <= 0) continue;
    int pid = 0, layer = 0;
    CFNumberRef p = CFDictionaryGetValue(w, kCGWindowOwnerPID);
    if (p) CFNumberGetValue(p, kCFNumberIntType, &pid);
    CFNumberRef l = CFDictionaryGetValue(w, kCGWindowLayer);
    if (l) CFNumberGetValue(l, kCFNumberIntType, &layer);
    BOOL whole = NO;
    CGDirectDisplayID ids[16];
    uint32_t nd = 0;
    if (!CGGetDisplaysWithRect(b, 16, ids, &nd))
      for (uint32_t j = 0; j < nd && !whole; j++) {
        CGRect d = CGDisplayBounds(ids[j]);
        whole = b.size.width >= d.size.width && b.size.height >= d.size.height;
      }
    on_screen[on_screen_n++] = (OnScreen){b, pid, layer, whole};
  }
  CFRelease(list);
}

/** Whether the window on top at this point (global points) is Superagent's or the menu bar's. */
static BOOL ignorable_at(CGPoint p) {
  for (CFIndex i = 0; i < on_screen_n; i++) {
    if (!CGRectContainsPoint(on_screen[i].b, p)) continue;
    // The menu bar (24) and its status items (25); its menus are 101 and count.
    if (on_screen[i].layer == 24 || on_screen[i].layer == 25) return YES;
    [own_lock lock];
    BOOL own = [own_pids containsObject:@(on_screen[i].pid)];
    [own_lock unlock];
    if (own) return YES;
    // A see-through overlay over a whole display above the apps (the Dock keeps one
    // at layer 20 at all times): it draws nothing there, look under it.
    if (on_screen[i].layer > 0 && on_screen[i].wholeDisplay) continue;
    return NO;
  }
  return NO;  // the desktop: counts
}

/**
 * A changed rectangle (stream pixels) whose centre and four inset corners are all
 * on top of Superagent's windows or the menu bar: not a change of the app an action
 * went to.
 */
static BOOL not_the_apps(CGRect r, double k, CGPoint origin) {
  refresh_windows([[NSDate date] timeIntervalSince1970] * 1000.0);
  if (!on_screen_n) return NO;
  CGRect g = CGRectMake(origin.x + r.origin.x * k, origin.y + r.origin.y * k, r.size.width * k,
                        r.size.height * k);
  CGRect in = CGRectInset(g, MIN(2, g.size.width / 4), MIN(2, g.size.height / 4));
  CGPoint pts[5] = {{CGRectGetMidX(g), CGRectGetMidY(g)},
                    {CGRectGetMinX(in), CGRectGetMinY(in)},
                    {CGRectGetMaxX(in), CGRectGetMinY(in)},
                    {CGRectGetMinX(in), CGRectGetMaxY(in)},
                    {CGRectGetMaxX(in), CGRectGetMaxY(in)}};
  for (int i = 0; i < 5; i++)
    if (!ignorable_at(pts[i])) return NO;
  return YES;
}

/** A dirty rectangle a blinking text caret could be: three pixels or less across. */
static BOOL caret_sized(CGRect r) { return r.size.width <= 3 || r.size.height <= 3; }

@interface Stream : NSObject <SCStreamOutput, SCStreamDelegate>
@property(nonatomic) SCStream *stream;
@property(nonatomic) SCDisplay *display;
@end

@implementation Stream {
  dispatch_queue_t _q;  // frames and snaps, one at a time
  CVPixelBufferRef _latest;
  uint64_t _seq;
  double _latestAt;  // when the newest complete frame's pixels were on screen
  double _seenAt;    // the newest frame of any status: nothing newer than _latest by then
  NSMutableArray<dispatch_block_t> *_waiting;  // snaps waiting for the next frame
  int _fps;
  double _clearedAt;  // frames from before this (an older window filter) are dropped
}

/** Forget every frame so far: the window filter changed, older pictures may show what it now leaves out. */
- (void)forget {
  double now = epoch_ms_now();
  dispatch_async(_q, ^{
    if (self->_latest) CVPixelBufferRelease(self->_latest);
    self->_latest = NULL;
    self->_seenAt = 0;
    self->_clearedAt = now;
  });
}

- (instancetype)initWithFps:(int)fps {
  if ((self = [super init])) {
    _q = dispatch_queue_create("screenstream.frames", DISPATCH_QUEUE_SERIAL);
    _waiting = [NSMutableArray array];
    _fps = fps;
  }
  return self;
}

- (dispatch_queue_t)queue {
  return _q;
}

- (void)stream:(SCStream *)stream
    didOutputSampleBuffer:(CMSampleBufferRef)sb
                   ofType:(SCStreamOutputType)type {
  if (type != SCStreamOutputTypeScreen || !CMSampleBufferIsValid(sb)) return;
  CFArrayRef atts = CMSampleBufferGetSampleAttachmentsArray(sb, false);
  NSDictionary *info =
      atts && CFArrayGetCount(atts) ? (__bridge NSDictionary *)CFArrayGetValueAtIndex(atts, 0) : nil;
  NSNumber *st = info[SCStreamFrameInfoStatus];
  SCFrameStatus status = st ? (SCFrameStatus)st.integerValue : SCFrameStatusComplete;
  NSNumber *dt = info[SCStreamFrameInfoDisplayTime];
  double at = dt ? epoch_ms_of(dt.unsignedLongLongValue) : epoch_ms_now();
  if (at < _clearedAt) return;  // made before the window filter changed
  if (status == SCFrameStatusIdle) {
    _seenAt = MAX(_seenAt, at);
    [self wake];
    return;
  }
  if (status != SCFrameStatusComplete) return;  // blank, suspended, started, stopped: no pixels
  CVPixelBufferRef pb = CMSampleBufferGetImageBuffer(sb);
  if (!pb) return;
  // What moved, from the window server's own dirty rectangles, each kept apart
  // (so the reader can tell a change in one window from one in another); a caret
  // blink is not a change. Past 24 rectangles, their union.
  NSArray *dirty = info[SCStreamFrameInfoDirtyRects];
  NSMutableArray<NSString *> *rects = [NSMutableArray array];
  CGRect all = CGRectNull;
  CGRect disp = self.display.frame;
  double k = disp.size.width / MAX(1.0, (double)CVPixelBufferGetWidth(pb));
  for (id d in dirty) {
    CGRect r;
    if (!CGRectMakeWithDictionaryRepresentation((__bridge CFDictionaryRef)d, &r)) continue;
    if (caret_sized(r)) continue;
    // Superagent's own windows (its chats animate all the time; computer use never
    // acts there) and the menu bar's clock and extras: not what an action did.
    if (not_the_apps(r, k, disp.origin)) continue;
    all = CGRectUnion(all, r);
    [rects addObject:[NSString stringWithFormat:@"[%d,%d,%d,%d]", (int)r.origin.x, (int)r.origin.y,
                                                (int)r.size.width, (int)r.size.height]];
  }
  if (!dirty) all = CGRectMake(0, 0, CVPixelBufferGetWidth(pb), CVPixelBufferGetHeight(pb));
  if (!dirty || rects.count > 24) {
    [rects removeAllObjects];
    if (!CGRectIsNull(all))
      [rects addObject:[NSString stringWithFormat:@"[%d,%d,%d,%d]", (int)all.origin.x, (int)all.origin.y,
                                                (int)all.size.width, (int)all.size.height]];
  }
  CVPixelBufferRetain(pb);
  if (_latest) CVPixelBufferRelease(_latest);
  _latest = pb;
  _seq++;
  _latestAt = at;
  _seenAt = MAX(_seenAt, at);
  if (rects.count)
    emit_line([NSString stringWithFormat:@"{\"ev\":\"change\",\"t\":%.1f,\"seq\":%llu,\"rects\":[%@]}", at, _seq,
                                         [rects componentsJoinedByString:@","]]);
  [self wake];
}

- (void)wake {
  NSArray *w = [_waiting copy];
  [_waiting removeAllObjects];
  for (dispatch_block_t b in w) b();
}

/**
 * The newest picture, once the stream has looked again since the request (or a
 * frame and a half has passed: on a still screen the stream may send nothing),
 * so a window that closed a moment ago is not still in it.
 */
- (void)snap:(double)notBefore {
  dispatch_async(_q, ^{
    // Already seen as of that moment: nothing to wait for.
    if (notBefore > 0 && self->_latest && self->_seenAt >= notBefore) {
      [self sendLatest];
      return;
    }
    __block BOOL sent = NO;
    double asked = epoch_ms_now();
    double needed = notBefore > 0 ? notBefore : asked;
    __block __weak dispatch_block_t weakOnFrame = nil;
    dispatch_block_t send = ^{
      if (sent) return;
      sent = YES;
      [self sendLatest];
    };
    // A frame captured before the moment asked for (delivered late) is not enough:
    // wait on for one that shows the screen as of then.
    dispatch_block_t onFrame = ^{
      if (sent) return;
      if (self->_seenAt < needed) {
        dispatch_block_t again = weakOnFrame;
        if (again) [self->_waiting addObject:again];
        return;
      }
      send();
    };
    weakOnFrame = onFrame;
    [self->_waiting addObject:onFrame];
    // Three frames: a still screen sends idle frames, which answer well before this.
    double wait = 3.0 / MAX(1, self->_fps);
    dispatch_after(dispatch_time(DISPATCH_TIME_NOW, (int64_t)(wait * NSEC_PER_SEC)), self->_q, ^{
      (void)onFrame;  // kept alive until the deadline
      if (sent) return;
      // Nothing from the stream in three frames: the screen is not known as of the
      // moment asked for. Say what was really seen; the reader captures instead.
      send();
    });
  });
}

- (void)sendLatest {
  CVPixelBufferRef pb = _latest;
  if (!pb) {
    emit_line(@"{\"ev\":\"frame\",\"bytes\":0}");
    return;
  }
  CVPixelBufferLockBaseAddress(pb, kCVPixelBufferLock_ReadOnly);
  size_t w = CVPixelBufferGetWidth(pb), h = CVPixelBufferGetHeight(pb);
  size_t stride = CVPixelBufferGetBytesPerRow(pb);
  const uint8_t *base = CVPixelBufferGetBaseAddress(pb);
  NSMutableData *px = [NSMutableData dataWithLength:w * h * 4];
  uint8_t *dst = px.mutableBytes;
  for (size_t y = 0; base && y < h; y++) memcpy(dst + y * w * 4, base + y * stride, w * 4);
  CVPixelBufferUnlockBaseAddress(pb, kCVPixelBufferLock_ReadOnly);
  NSData *head = [[NSString
      stringWithFormat:@"{\"ev\":\"frame\",\"seq\":%llu,\"t\":%.1f,\"asOf\":%.1f,\"w\":%zu,\"h\":%zu,\"bytes\":%zu}\n",
                       _seq, _latestAt, _seenAt, w, h, px.length] dataUsingEncoding:NSUTF8StringEncoding];
  dispatch_async(outq, ^{
    fwrite(head.bytes, 1, head.length, stdout);
    fwrite(px.bytes, 1, px.length, stdout);
    fflush(stdout);
  });
}

- (void)stream:(SCStream *)stream didStopWithError:(NSError *)error {
  fail([NSString stringWithFormat:@"the stream stopped: %@", error.localizedDescription]);
}
@end

static Stream *S;

static void set_excluded(NSString *args) {
  // "GEN LIST": the reply carries GEN, so an older request's reply is not taken for a newer one.
  NSArray<NSString *> *parts = [args componentsSeparatedByString:@" "];
  if (parts.count != 2) return;
  long long gen = parts[0].longLongValue;
  NSString *list = parts[1];
  NSMutableSet<NSNumber *> *ids = [NSMutableSet set];
  if (![list isEqualToString:@"-"])
    for (NSString *p in [list componentsSeparatedByString:@","])
      if (p.longLongValue > 0) [ids addObject:@(p.longLongValue)];
  [SCShareableContent getShareableContentExcludingDesktopWindows:NO
                                             onScreenWindowsOnly:NO
                                               completionHandler:^(SCShareableContent *content, NSError *err) {
    if (!content) return;
    NSMutableArray<SCWindow *> *out = [NSMutableArray array];
    for (SCWindow *w in content.windows)
      if ([ids containsObject:@(w.windowID)]) [out addObject:w];
    // A window not found (just made, not yet known) is not left out: no reply, the
    // reader keeps capturing and asks again.
    BOOL all = out.count == ids.count;
    SCContentFilter *f = [[SCContentFilter alloc] initWithDisplay:S.display excludingWindows:out];
    [S.stream updateContentFilter:f
                completionHandler:^(NSError *e) {
                  if (e) return;
                  // Pictures from before may show what is now left out.
                  [S forget];
                  // Only once it is applied may frames be trusted to leave them out.
                  if (all)
                    emit_line([NSString stringWithFormat:@"{\"ev\":\"excluded\",\"gen\":%lld}", gen]);
                }];
  }];
}

int main(int argc, char **argv) {
  @autoreleasepool {
    outq = dispatch_queue_create("screenstream.out", DISPATCH_QUEUE_SERIAL);
    mach_timebase_info(&tb);
    if (argc < 5) fail(@"usage: screenstream DISPLAY_ID WIDTH HEIGHT FPS");
    if (!from_superagent()) fail(@"this helper only runs when Superagent itself starts it");
    own_lock = [NSLock new];
    own_pids = [NSMutableSet setWithObject:@(getppid())];
    CGDirectDisplayID want = (CGDirectDisplayID)strtoul(argv[1], NULL, 10);
    int width = atoi(argv[2]), height = atoi(argv[3]), fps = atoi(argv[4]);
    if (width < 16 || height < 16 || width > 8192 || height > 8192 || fps < 1 || fps > 60)
      fail(@"bad size or rate");
    S = [[Stream alloc] initWithFps:fps];
    [SCShareableContent getShareableContentExcludingDesktopWindows:NO
                                               onScreenWindowsOnly:NO
                                                 completionHandler:^(SCShareableContent *content, NSError *err) {
      if (!content) fail(err.localizedDescription ?: @"no screen recording permission");
      SCDisplay *display = nil;
      for (SCDisplay *d in content.displays)
        if (d.displayID == want) display = d;
      if (!display) fail(@"no such display");
      S.display = display;
      SCContentFilter *filter = [[SCContentFilter alloc] initWithDisplay:display excludingWindows:@[]];
      SCStreamConfiguration *cfg = [[SCStreamConfiguration alloc] init];
      cfg.width = width;
      cfg.height = height;
      cfg.minimumFrameInterval = CMTimeMake(1, fps);
      cfg.pixelFormat = kCVPixelFormatType_32BGRA;
      cfg.colorSpaceName = kCGColorSpaceSRGB;
      cfg.showsCursor = NO;
      cfg.queueDepth = 5;
      SCStream *stream = [[SCStream alloc] initWithFilter:filter configuration:cfg delegate:S];
      NSError *addErr = nil;
      if (![stream addStreamOutput:S type:SCStreamOutputTypeScreen sampleHandlerQueue:[S queue] error:&addErr])
        fail(addErr.localizedDescription ?: @"could not add the output");
      S.stream = stream;
      [stream startCaptureWithCompletionHandler:^(NSError *e) {
        if (e) fail(e.localizedDescription);
        emit_line([NSString stringWithFormat:@"{\"ev\":\"ready\",\"w\":%d,\"h\":%d}", width, height]);
      }];
    }];
    // Commands, on a thread of their own; stdin closing (the app gone) ends it.
    [NSThread detachNewThreadWithBlock:^{
      char line[4096];
      while (fgets(line, sizeof line, stdin)) {
        NSString *cmd = [[NSString stringWithUTF8String:line]
            stringByTrimmingCharactersInSet:[NSCharacterSet whitespaceAndNewlineCharacterSet]];
        if ([cmd isEqualToString:@"snap"] || [cmd hasPrefix:@"snap "])
          [S snap:cmd.length > 5 ? [cmd substringFromIndex:5].doubleValue : 0];
        else if ([cmd hasPrefix:@"exclude "])
          set_excluded([cmd substringFromIndex:8]);
        else if ([cmd hasPrefix:@"own "]) {
          // More of Superagent's processes whose windows' changes are not the app's (the parent always is).
          NSMutableSet *next = [NSMutableSet setWithObject:@(getppid())];
          for (NSString *p in [[cmd substringFromIndex:4] componentsSeparatedByString:@","])
            if (p.intValue > 0) [next addObject:@(p.intValue)];
          [own_lock lock];
          own_pids = next;
          [own_lock unlock];
        } else if ([cmd isEqualToString:@"quit"])
          break;
      }
      [S.stream stopCaptureWithCompletionHandler:^(NSError *e) { exit(0); }];
      dispatch_after(dispatch_time(DISPATCH_TIME_NOW, NSEC_PER_SEC / 2), dispatch_get_main_queue(), ^{ exit(0); });
    }];
    dispatch_main();
  }
  return 0;
}
