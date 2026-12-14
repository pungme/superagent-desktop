// keywatch: the ears of the review pause. It only LISTENS (a listen-only event
// tap): it never posts, blocks or changes an event, and it never reads which
// key, only that Esc, or some other key, or the mouse, was used by a person.
// Output, one line per event on stdout:
//
//   esc          the Escape key went down
//   key          any other key went down
//   mouse DX DY  the mouse moved by that much (points)
//
// Events posted by software (computer use's own hands, the phone's remote
// control) carry the poster's process id and are skipped: only hardware counts.
//
//   keywatch                 watch until the parent goes
//   keywatch trusted         {"listen":true|false} whether Input Monitoring is allowed
//   keywatch request         ask macOS for Input Monitoring (shows its own prompt)
//   keywatch --dry           no tap: each line read on stdin is echoed as an event
//                            ("esc", "key", "mouse 3 4"); a line starting "soft "
//                            stands for an event posted by software and is skipped,
//                            so tests can run it
//
// Without Input Monitoring macOS refuses the tap: it prints {"ok":false} and
// exits, and the app falls back to the Stop button and its stop shortcut.
#include <ApplicationServices/ApplicationServices.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>

static pid_t parent;
static CFMachPortRef tapRef;  // kept so a disabled tap can be switched back on

static CGEventRef onEvent(CGEventTapProxy proxy, CGEventType type, CGEventRef e, void *ref) {
  (void)proxy;
  (void)ref;
  // macOS switches a tap off when it is slow or on a burst of input; without this the
  // helper goes deaf while still running, and the app believes it is listening.
  if (type == kCGEventTapDisabledByTimeout || type == kCGEventTapDisabledByUserInput) {
    if (tapRef) CGEventTapEnable(tapRef, true);
    return e;
  }
  // Posted by a program, not a person.
  if (CGEventGetIntegerValueField(e, kCGEventSourceUnixProcessID) != 0) return e;
  if (type == kCGEventKeyDown) {
    if (CGEventGetIntegerValueField(e, kCGKeyboardEventAutorepeat)) return e;
    long code = CGEventGetIntegerValueField(e, kCGKeyboardEventKeycode);
    printf(code == 53 ? "esc\n" : "key\n");
    fflush(stdout);
  } else {
    long dx = CGEventGetIntegerValueField(e, kCGMouseEventDeltaX);
    long dy = CGEventGetIntegerValueField(e, kCGMouseEventDeltaY);
    printf("mouse %ld %ld\n", dx, dy);
    fflush(stdout);
  }
  return e;
}

static void checkParent(CFRunLoopTimerRef t, void *info) {
  (void)t;
  (void)info;
  if (getppid() != parent) exit(0);
  // Belt and braces: the disabled callback can be missed, so look once a second too.
  if (tapRef && !CGEventTapIsEnabled(tapRef)) CGEventTapEnable(tapRef, true);
}

int main(int argc, char **argv) {
  int dry = 0;
  int i = 1;
  if (i < argc && !strcmp(argv[i], "--dry")) { dry = 1; i++; }
  const char *act = i < argc ? argv[i] : "watch";
  if (!strcmp(act, "trusted")) {
    printf("{\"listen\":%s}\n", dry || CGPreflightListenEventAccess() ? "true" : "false");
    return 0;
  }
  if (!strcmp(act, "request")) {
    if (!dry) CGRequestListenEventAccess();
    printf("{\"ok\":true}\n");
    return 0;
  }
  if (dry) {
    char line[128];
    printf("ready\n");
    fflush(stdout);
    while (fgets(line, sizeof line, stdin)) {
      line[strcspn(line, "\n")] = 0;
      if (!strcmp(line, "esc") || !strcmp(line, "key") || !strncmp(line, "mouse ", 6)) {
        printf("%s\n", line);
        fflush(stdout);
      }
    }
    return 0;
  }
  parent = getppid();
  CGEventMask mask = CGEventMaskBit(kCGEventKeyDown) | CGEventMaskBit(kCGEventMouseMoved) |
                     CGEventMaskBit(kCGEventLeftMouseDragged) |
                     CGEventMaskBit(kCGEventRightMouseDragged);
  CFMachPortRef tap = tapRef = CGEventTapCreate(kCGSessionEventTap, kCGHeadInsertEventTap,
                                       kCGEventTapOptionListenOnly, mask, onEvent, NULL);
  if (!tap) {
    printf("{\"ok\":false}\n");
    return 1;
  }
  CFRunLoopSourceRef src = CFMachPortCreateRunLoopSource(NULL, tap, 0);
  CFRunLoopAddSource(CFRunLoopGetCurrent(), src, kCFRunLoopCommonModes);
  CGEventTapEnable(tap, true);
  CFRunLoopTimerRef timer =
      CFRunLoopTimerCreate(NULL, CFAbsoluteTimeGetCurrent() + 1, 1, 0, 0, checkParent, NULL);
  CFRunLoopAddTimer(CFRunLoopGetCurrent(), timer, kCFRunLoopCommonModes);
  printf("ready\n");
  fflush(stdout);
  CFRunLoopRun();
  return 0;
}
