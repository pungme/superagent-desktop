// ring: shows where computer use is about to act. A ring at a point on the
// screen, with a word or two under it, for under a second, then gone.
//
//   ring X Y ["Clicking Save"] [MS]
//
// X and Y are points on the desktop, top left 0,0, as cuse takes them. The
// ring is drawn in a window of its own that takes no clicks (they go to what
// is under it), never takes focus, has no Dock icon, floats over everything
// including full-screen apps, and is left out of screenshots and screen
// shares: the agent photographs the screen to see it, and must see what is
// under the ring, not the ring.
//
// It only draws. It posts no events and reads nothing.

#import <Cocoa/Cocoa.h>
#import <QuartzCore/QuartzCore.h>

// --- shapes -------------------------------------------------------------------
//
//   ring --shape KIND MS COLOR TEXT NUMBERS...
//
//   circle  X Y [R]            a circle around a point
//   box     X Y W H            a rounded box with its top left at X Y
//   arrow   X1 Y1 X2 Y2        a line from 1 with its head at 2
//   text    X Y                a note whose middle is at X Y
//
// COLOR is a hex like 4f8cff. TEXT may be empty. Every shape carries a small
// "Superagent" tag, so the person can always tell it is not part of an app's own
// screen. Same window rules as the ring: no clicks, no focus, above full-screen
// apps, left out of screenshots. RING_PNG=path draws the same picture into a PNG
// instead of onto the screen (RING_BACKDROP=light|dark) so it can be looked at
// without the screen being read; used by tests only.

static NSColor *hexColor(const char *h) {
  unsigned v = 0x4f8cff;
  if (h && strlen(h) == 6) sscanf(h, "%x", &v);
  return [NSColor colorWithSRGBRed:((v >> 16) & 255) / 255.0 green:((v >> 8) & 255) / 255.0 blue:(v & 255) / 255.0 alpha:1];
}

static NSView *pill(NSString *text, CGFloat maxW, CGFloat *outW) {
  NSMutableAttributedString *a = [[NSMutableAttributedString alloc] init];
  [a appendAttributedString:[[NSAttributedString alloc] initWithString:@"Superagent"
    attributes:@{NSFontAttributeName: [NSFont systemFontOfSize:10 weight:NSFontWeightBold],
                 NSForegroundColorAttributeName: [NSColor colorWithWhite:1 alpha:0.62]}]];
  if (text.length)
    [a appendAttributedString:[[NSAttributedString alloc] initWithString:[@"  " stringByAppendingString:text]
      attributes:@{NSFontAttributeName: [NSFont systemFontOfSize:13 weight:NSFontWeightSemibold],
                   NSForegroundColorAttributeName: NSColor.whiteColor}]];
  CGSize sz = [a size];
  CGFloat w = MIN(ceil(sz.width) + 22, maxW);
  NSView *p = [[NSView alloc] initWithFrame:NSMakeRect(0, 0, w, 28)];
  p.wantsLayer = YES;
  p.layer.backgroundColor = [NSColor colorWithSRGBRed:0.09 green:0.10 blue:0.12 alpha:0.94].CGColor;
  p.layer.cornerRadius = 14;
  p.layer.borderWidth = 1;
  p.layer.borderColor = [NSColor colorWithWhite:1 alpha:0.18].CGColor;
  CATextLayer *tl = [CATextLayer layer];
  tl.string = a;
  tl.truncationMode = kCATruncationEnd;
  tl.contentsScale = 2;
  tl.frame = CGRectMake(11, (28 - ceil(sz.height)) / 2, w - 22, ceil(sz.height));
  [p.layer addSublayer:tl];
  *outW = w;
  return p;
}

static int shape_main(int argc, const char **argv) {
  if (argc < 6) { printf("{\"ok\":false,\"error\":\"ring --shape KIND MS COLOR TEXT NUMBERS\"}\n"); return 1; }
  NSString *kind = [NSString stringWithUTF8String:argv[2]];
  int ms = atoi(argv[3]);
  if (ms < 300) ms = 300;
  if (ms > 15000) ms = 15000;
  NSColor *col = hexColor(argv[4]);
  NSString *text = [NSString stringWithUTF8String:argv[5]];
  double n[4] = {0, 0, 0, 0};
  int have = 0;
  for (int i = 6; i < argc && have < 4; i++) n[have++] = atof(argv[i]);
  CGRect box;       // the shape's own bounds, desktop points, top left origin
  CGPoint tag;      // where the tag's top left goes
  if ([kind isEqualToString:@"circle"]) {
    double r = have > 2 && n[2] > 4 ? n[2] : 40;
    box = CGRectMake(n[0] - r, n[1] - r, 2 * r, 2 * r);
    tag = CGPointMake(box.origin.x + r, box.origin.y + 2 * r + 8);
  } else if ([kind isEqualToString:@"box"] && have >= 4) {
    box = CGRectMake(n[0], n[1], MAX(n[2], 4), MAX(n[3], 4));
    tag = CGPointMake(box.origin.x, box.origin.y + box.size.height + 8);
  } else if ([kind isEqualToString:@"arrow"] && have >= 4) {
    box = CGRectMake(MIN(n[0], n[2]), MIN(n[1], n[3]), fabs(n[2] - n[0]), fabs(n[3] - n[1]));
    tag = CGPointMake(n[0], n[1] + (n[3] < n[1] ? 10 : -38));
  } else if ([kind isEqualToString:@"text"]) {
    box = CGRectMake(n[0], n[1], 1, 1);
    tag = CGPointMake(n[0], n[1]);
  } else { printf("{\"ok\":false,\"error\":\"unknown shape or missing numbers\"}\n"); return 1; }

  CGFloat pillW = 0;
  NSView *p = pill(text, 420, &pillW);
  CGFloat tagX = [kind isEqualToString:@"text"] || [kind isEqualToString:@"circle"] ? tag.x - pillW / 2 : tag.x;
  if ([kind isEqualToString:@"arrow"] && n[2] > n[0]) tagX = tag.x - pillW + 40;
  if ([kind isEqualToString:@"text"]) tag.y -= 14;
  CGRect pillR = CGRectMake(tagX, tag.y, pillW, 28);
  CGRect all = CGRectUnion(CGRectInset(box, -24, -24), CGRectInset(pillR, -8, -8));

  [NSApplication sharedApplication];
  [NSApp setActivationPolicy:NSApplicationActivationPolicyAccessory];
  CGFloat top = NSMaxY([NSScreen screens].firstObject.frame);
  NSRect frame = NSMakeRect(all.origin.x, top - all.origin.y - all.size.height, all.size.width, all.size.height);
  NSWindow *win = [[NSWindow alloc] initWithContentRect:frame styleMask:NSWindowStyleMaskBorderless
                                                backing:NSBackingStoreBuffered defer:NO];
  win.opaque = NO; win.backgroundColor = NSColor.clearColor; win.hasShadow = NO;
  win.ignoresMouseEvents = YES;
  win.level = NSScreenSaverWindowLevel;
  win.sharingType = NSWindowSharingNone;
  win.collectionBehavior = NSWindowCollectionBehaviorCanJoinAllSpaces | NSWindowCollectionBehaviorFullScreenAuxiliary |
                           NSWindowCollectionBehaviorStationary | NSWindowCollectionBehaviorIgnoresCycle;
  win.title = @"superagent-overlay";
  NSView *v = win.contentView;
  v.wantsLayer = YES;
  CGFloat H = all.size.height;
  // desktop point -> layer point
  CGPoint (^L)(double, double) = ^CGPoint(double px, double py) { return CGPointMake(px - all.origin.x, H - (py - all.origin.y)); };

  CAShapeLayer *sl = [CAShapeLayer layer];
  sl.fillColor = NULL; sl.strokeColor = col.CGColor; sl.lineWidth = 4; sl.lineCap = kCALineCapRound; sl.lineJoin = kCALineJoinRound;
  CGMutablePathRef path = CGPathCreateMutable();
  if ([kind isEqualToString:@"circle"]) {
    CGPoint a = L(box.origin.x, box.origin.y + box.size.height);
    CGPathAddEllipseInRect(path, NULL, CGRectMake(a.x, a.y, box.size.width, box.size.height));
    sl.fillColor = [col colorWithAlphaComponent:0.14].CGColor;
  } else if ([kind isEqualToString:@"box"]) {
    CGPoint a = L(box.origin.x, box.origin.y + box.size.height);
    CGPathAddRoundedRect(path, NULL, CGRectMake(a.x, a.y, box.size.width, box.size.height), 8, 8);
    sl.fillColor = [col colorWithAlphaComponent:0.10].CGColor;
  } else if ([kind isEqualToString:@"arrow"]) {
    CGPoint a = L(n[0], n[1]), b = L(n[2], n[3]);
    CGPathMoveToPoint(path, NULL, a.x, a.y);
    CGPathAddLineToPoint(path, NULL, b.x, b.y);
    double ang = atan2(b.y - a.y, b.x - a.x), hl = 18;
    CGPathMoveToPoint(path, NULL, b.x - hl * cos(ang - 0.45), b.y - hl * sin(ang - 0.45));
    CGPathAddLineToPoint(path, NULL, b.x, b.y);
    CGPathAddLineToPoint(path, NULL, b.x - hl * cos(ang + 0.45), b.y - hl * sin(ang + 0.45));
  }
  if (![kind isEqualToString:@"text"]) { sl.path = path; [v.layer addSublayer:sl]; }
  CGPathRelease(path);

  CGPoint pl = L(pillR.origin.x, pillR.origin.y + 28);
  p.frame = NSMakeRect(pl.x, pl.y, pillW, 28);
  [v addSubview:p];

  CABasicAnimation *pop = [CABasicAnimation animationWithKeyPath:@"opacity"];
  pop.fromValue = @0; pop.toValue = @1; pop.duration = 0.15;
  [v.layer addAnimation:pop forKey:@"in"];
  CABasicAnimation *fade = [CABasicAnimation animationWithKeyPath:@"opacity"];
  fade.fromValue = @1; fade.toValue = @0; fade.duration = 0.25;
  fade.beginTime = CACurrentMediaTime() + ms / 1000.0 - 0.25;
  fade.fillMode = kCAFillModeForwards; fade.removedOnCompletion = NO;
  [v.layer addAnimation:fade forKey:@"fade"];

  const char *png = getenv("RING_PNG");
  if (png && *png) {
    // A picture of the overlay on a plain backdrop, drawn from its own layers.
    const char *bd = getenv("RING_BACKDROP");
    BOOL dark = bd && !strcmp(bd, "dark");
    int S = 2, W = (int)all.size.width, Hh = (int)all.size.height;
    CGColorSpaceRef cs = CGColorSpaceCreateWithName(kCGColorSpaceSRGB);
    CGContextRef cg = CGBitmapContextCreate(NULL, W * S, Hh * S, 8, 0, cs, kCGImageAlphaPremultipliedFirst);
    CGContextScaleCTM(cg, S, S);
    CGContextSetFillColorWithColor(cg, (dark ? [NSColor colorWithSRGBRed:0.12 green:0.12 blue:0.14 alpha:1] : [NSColor colorWithSRGBRed:0.96 green:0.96 blue:0.97 alpha:1]).CGColor);
    CGContextFillRect(cg, CGRectMake(0, 0, W, Hh));
    v.frame = NSMakeRect(0, 0, W, Hh);
    v.layer.frame = v.frame;
    [v.layer removeAllAnimations];
    [v.layer renderInContext:cg];
    // renderInContext skips subviews' layers that are not yet laid out; lay out first.
    for (NSView *sub in v.subviews) { CGContextSaveGState(cg); CGContextTranslateCTM(cg, sub.frame.origin.x, sub.frame.origin.y); [sub.layer renderInContext:cg]; CGContextRestoreGState(cg); }
    CGImageRef img = CGBitmapContextCreateImage(cg);
    NSBitmapImageRep *rep = [[NSBitmapImageRep alloc] initWithCGImage:img];
    [[rep representationUsingType:NSBitmapImageFileTypePNG properties:@{}] writeToFile:[NSString stringWithUTF8String:png] atomically:YES];
    printf("{\"ok\":true,\"png\":true}\n");
    return 0;
  }

  [win orderFrontRegardless];
  printf("{\"ok\":true,\"window\":%ld}\n", (long)win.windowNumber);
  fflush(stdout);
  dispatch_after(dispatch_time(DISPATCH_TIME_NOW, (int64_t)ms * NSEC_PER_MSEC), dispatch_get_main_queue(), ^{ exit(0); });
  [NSApp run];
  return 0;
}

int main(int argc, const char **argv) {
  @autoreleasepool {
    if (argc > 1 && !strcmp(argv[1], "--shape")) return shape_main(argc, argv);
    if (argc < 3) { printf("{\"ok\":false,\"error\":\"ring X Y [LABEL] [MS]\"}\n"); return 1; }
    double x = atof(argv[1]), y = atof(argv[2]);
    NSString *label = argc > 3 ? [NSString stringWithUTF8String:argv[3]] : @"";
    int ms = argc > 4 ? atoi(argv[4]) : 900;
    if (ms < 200) ms = 200;
    if (ms > 4000) ms = 4000;

    [NSApplication sharedApplication];
    [NSApp setActivationPolicy:NSApplicationActivationPolicyAccessory];

    // The desktop's top is the top of the screen the menu bar is on.
    CGFloat top = NSMaxY([NSScreen screens].firstObject.frame);
    CGFloat w = label.length ? 260 : 96, h = label.length ? 132 : 96;
    NSRect frame = NSMakeRect(x - w / 2, top - y - 48, w, h);
    if (label.length) frame.origin.y = top - y - 48 - (h - 96);

    NSWindow *win = [[NSWindow alloc] initWithContentRect:frame
                                                styleMask:NSWindowStyleMaskBorderless
                                                  backing:NSBackingStoreBuffered
                                                    defer:NO];
    win.opaque = NO;
    win.backgroundColor = NSColor.clearColor;
    win.hasShadow = NO;
    win.ignoresMouseEvents = YES;
    win.level = NSScreenSaverWindowLevel;
    win.sharingType = NSWindowSharingNone;
    win.collectionBehavior = NSWindowCollectionBehaviorCanJoinAllSpaces | NSWindowCollectionBehaviorFullScreenAuxiliary |
                             NSWindowCollectionBehaviorStationary | NSWindowCollectionBehaviorIgnoresCycle;
    win.title = @"superagent-ring";

    NSView *v = win.contentView;
    v.wantsLayer = YES;
    CGPoint c = CGPointMake(w / 2, h - 48);
    NSColor *blue = [NSColor colorWithSRGBRed:0.31 green:0.55 blue:1.0 alpha:1.0];

    CAShapeLayer *ring = [CAShapeLayer layer];
    ring.path = CGPathCreateWithEllipseInRect(CGRectMake(-22, -22, 44, 44), NULL);
    ring.position = c;
    ring.fillColor = [blue colorWithAlphaComponent:0.16].CGColor;
    ring.strokeColor = blue.CGColor;
    ring.lineWidth = 3;
    [v.layer addSublayer:ring];

    CAShapeLayer *dot = [CAShapeLayer layer];
    dot.path = CGPathCreateWithEllipseInRect(CGRectMake(-3.5, -3.5, 7, 7), NULL);
    dot.position = c;
    dot.fillColor = blue.CGColor;
    [v.layer addSublayer:dot];

    if (label.length) {
      NSTextField *t = [NSTextField labelWithString:label];
      t.font = [NSFont systemFontOfSize:12 weight:NSFontWeightSemibold];
      t.textColor = NSColor.whiteColor;
      t.alignment = NSTextAlignmentCenter;
      t.lineBreakMode = NSLineBreakByTruncatingTail;
      [t sizeToFit];
      CGFloat tw = MIN(t.frame.size.width + 20, w - 8);
      NSView *pill = [[NSView alloc] initWithFrame:NSMakeRect((w - tw) / 2, 6, tw, 24)];
      pill.wantsLayer = YES;
      pill.layer.backgroundColor = [NSColor colorWithSRGBRed:0.09 green:0.10 blue:0.12 alpha:0.92].CGColor;
      pill.layer.cornerRadius = 12;
      t.frame = NSMakeRect(8, 4, tw - 16, 16);
      [pill addSubview:t];
      [v addSubview:pill];
    }

    // Closes in on the point, so the eye is led to it, then fades.
    CABasicAnimation *shrink = [CABasicAnimation animationWithKeyPath:@"transform.scale"];
    shrink.fromValue = @2.2; shrink.toValue = @1.0; shrink.duration = 0.28;
    shrink.timingFunction = [CAMediaTimingFunction functionWithName:kCAMediaTimingFunctionEaseOut];
    [ring addAnimation:shrink forKey:@"shrink"];
    CABasicAnimation *fade = [CABasicAnimation animationWithKeyPath:@"opacity"];
    fade.fromValue = @1.0; fade.toValue = @0.0; fade.duration = 0.25;
    fade.beginTime = CACurrentMediaTime() + ms / 1000.0 - 0.25;
    fade.fillMode = kCAFillModeForwards; fade.removedOnCompletion = NO;
    [v.layer addAnimation:fade forKey:@"fade"];

    [win orderFrontRegardless];
    printf("{\"ok\":true,\"window\":%ld}\n", (long)win.windowNumber);
    fflush(stdout);
    dispatch_after(dispatch_time(DISPATCH_TIME_NOW, (int64_t)ms * NSEC_PER_MSEC), dispatch_get_main_queue(), ^{ exit(0); });
    [NSApp run];
  }
  return 0;
}
