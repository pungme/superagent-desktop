// A stand-in password manager for the live-stream spec (computer-stream-real.spec.ts):
// built into an .app whose bundle id starts with one of the off-limits prefixes
// (com.bitwarden.), so computer use must treat its window as secret. It shows a
// plain solid square in a corner of the main display, holds no secret at all,
// never becomes the active app, and takes commands on stdin:
//   show | hide | color R G B (0-255) | quit
// It prints "READY pid=N" once the window is up, and "OK <cmd>" after each command
// has been drawn.
#import <Cocoa/Cocoa.h>
#import <QuartzCore/QuartzCore.h>

static NSWindow *W;

// macOS may make a newly started app the active one; that would take the keyboard
// from whoever is at the Mac (and put a password manager in front), so it is handed back.
@interface Back : NSObject
@end
@implementation Back
- (void)became:(NSNotification *)n {
  [NSApp deactivate];
  printf("ACTIVATED, handed back\n");
  fflush(stdout);
}
@end

static void say(NSString *s) {
  printf("%s\n", s.UTF8String);
  fflush(stdout);
}

int main(void) {
  @autoreleasepool {
    [NSApplication sharedApplication];
    [NSApp setActivationPolicy:NSApplicationActivationPolicyAccessory];
    static Back *back;
    back = [Back new];
    [[NSNotificationCenter defaultCenter] addObserver:back
                                             selector:@selector(became:)
                                                 name:NSApplicationDidBecomeActiveNotification
                                               object:nil];
    NSRect screen = NSScreen.mainScreen.frame;
    // Bottom-right corner, clear of the Dock's usual middle and of the dot (bottom-left by default).
    NSRect at = NSMakeRect(NSMaxX(screen) - 260, NSMinY(screen) + 120, 220, 140);
    W = [[NSWindow alloc] initWithContentRect:at
                                    styleMask:NSWindowStyleMaskBorderless
                                      backing:NSBackingStoreBuffered
                                        defer:NO];
    W.level = NSFloatingWindowLevel;
    W.backgroundColor = [NSColor colorWithSRGBRed:1 green:0 blue:0 alpha:1];
    W.hasShadow = NO;
    W.collectionBehavior = NSWindowCollectionBehaviorCanJoinAllSpaces;
    [W orderFrontRegardless];
    [NSThread detachNewThreadWithBlock:^{
      char line[256];
      while (fgets(line, sizeof line, stdin)) {
        NSString *cmd = [[NSString stringWithUTF8String:line]
            stringByTrimmingCharactersInSet:NSCharacterSet.whitespaceAndNewlineCharacterSet];
        dispatch_sync(dispatch_get_main_queue(), ^{
          if ([cmd isEqualToString:@"show"]) [W orderFrontRegardless];
          else if ([cmd isEqualToString:@"hide"]) [W orderOut:nil];
          else if ([cmd hasPrefix:@"color "]) {
            NSArray *p = [[cmd substringFromIndex:6] componentsSeparatedByString:@" "];
            if (p.count == 3)
              W.backgroundColor = [NSColor colorWithSRGBRed:[p[0] doubleValue] / 255
                                                      green:[p[1] doubleValue] / 255
                                                       blue:[p[2] doubleValue] / 255
                                                      alpha:1];
            [W display];
          } else if ([cmd isEqualToString:@"quit"]) exit(0);
          [CATransaction flush];
        });
        say([@"OK " stringByAppendingString:cmd]);
      }
      exit(0);
    }];
    dispatch_after(dispatch_time(DISPATCH_TIME_NOW, 200 * NSEC_PER_MSEC), dispatch_get_main_queue(), ^{
      say([NSString stringWithFormat:@"READY pid=%d window=%ld", getpid(), (long)W.windowNumber]);
    });
    [NSApp run];
  }
  return 0;
}
