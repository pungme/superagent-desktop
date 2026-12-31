#!/bin/sh
# Compile the simulator framebuffer helper. macOS only, and entirely optional:
# if this fails the app falls back to the screenshot mirror, so never hard-fail
# the build over it.
set -e
cd "$(dirname "$0")"
[ "$(uname)" = "Darwin" ] || { echo "simfb: not macOS, skipping"; exit 0; }
command -v clang >/dev/null 2>&1 || { echo "simfb: no clang, skipping"; exit 0; }
clang -O2 -fobjc-arc -mmacosx-version-min=11.0 \
  -framework Foundation -framework CoreGraphics -framework ImageIO \
  -framework IOSurface -framework UniformTypeIdentifiers \
  -o simfb simfb.m
echo "simfb: built"

# The hands of computer use (cuse.c): optional in the same way. Without it the
# agent is told computer use is unavailable rather than the build failing.
clang -O2 -mmacosx-version-min=11.0 \
  -framework ApplicationServices -framework CoreFoundation \
  -o cuse cuse.c && echo "cuse: built" || echo "cuse: not built, skipping"

# The ring that shows where computer use is about to act (ring.m). It only
# draws; without it actions simply happen unannounced.
clang -O2 -fobjc-arc -mmacosx-version-min=11.0 \
  -framework Cocoa -framework QuartzCore \
  -o ring ring.m && echo "ring: built" || echo "ring: not built, skipping"

# The ears of the review pause (keywatch.c): listen-only, so a person's Esc, key
# or mouse move is noticed. Without it only the Stop button and its shortcut stop.
clang -O2 -mmacosx-version-min=11.0 \
  -framework ApplicationServices -framework CoreFoundation \
  -o keywatch keywatch.c && echo "keywatch: built" || echo "keywatch: not built, skipping"

# The live stream of the display for computer use (screenstream.m, T3): a look
# reads its memory instead of a ~280 ms capture. Without it computer use
# captures each picture as before.
if [ -f screenstream.m ]; then
  clang -O2 -fobjc-arc -mmacosx-version-min=13.0 \
    -framework Foundation -framework CoreMedia -framework CoreVideo \
    -framework CoreGraphics -framework ScreenCaptureKit -framework Security \
    -o screenstream screenstream.m && echo "screenstream: built" || echo "screenstream: not built, skipping"
else
  echo "screenstream: no source, skipping"
fi

# Simulator input the way Xcode 27 takes it (siminput.m): through dtuhidd.
# Without it input goes through baguette, which Xcode 27 silently ignores.
clang -O2 -fobjc-arc -mmacosx-version-min=11.0 \
  -framework Foundation \
  -o siminput siminput.m && echo "siminput: built" || echo "siminput: not built, skipping"

# The simulator's screen embedded in the window (simview.m), a Node-API
# module. Node-API is ABI-stable, so the headers of whichever Node is building
# do for Electron's. Without it the pane streams the screen instead.
NODE_INC="$(node -p "require('path').join(process.execPath, '..', '..', 'include', 'node')" 2>/dev/null || true)"
if [ -n "$NODE_INC" ] && [ -f "$NODE_INC/node_api.h" ]; then
  clang -O2 -fobjc-arc -mmacosx-version-min=11.0 -I"$NODE_INC" \
    -bundle -undefined dynamic_lookup \
    -framework Foundation -framework AppKit -framework QuartzCore -framework IOSurface \
    -o simview.node simview.m && echo "simview: built" || echo "simview: not built, skipping"
  # Saved logins' rollback counter in the Keychain (keychain.m), read and written
  # by the app's own process. Without it "Always" is not honoured (every use asks).
  clang -O2 -fobjc-arc -mmacosx-version-min=11.0 -I"$NODE_INC" \
    -bundle -undefined dynamic_lookup \
    -framework Foundation -framework Security \
    -o keychain.node keychain.m && echo "keychain: built" || echo "keychain: not built, skipping"
else
  echo "simview: no Node-API headers, skipping"
fi

# Dictation's on-device engine (dictate.swift): Apple's SpeechTranscriber,
# macOS 26+. Needs the macOS 26 SDK to build; without it (or on an older Mac
# at run time) dictation falls back to Whisper in the page.
if command -v swiftc >/dev/null 2>&1; then
  swiftc -O -parse-as-library -swift-version 5 -target "$(uname -m)-apple-macos13.0" \
    -o dictate dictate.swift 2>/dev/null && echo "dictate: built" \
    || echo "dictate: not built (needs the macOS 26 SDK), dictation uses Whisper"
else
  echo "dictate: no swiftc, skipping"
fi

# The Dot's warm voice (voice.swift): AVSpeechSynthesizer kept loaded, so a spoken
# reply starts in tens of milliseconds instead of ~700 (`say` reloads the voice
# every time). Optional: without it the Dot speaks through `say`.
if command -v swiftc >/dev/null 2>&1; then
  swiftc -O -swift-version 5 -target "$(uname -m)-apple-macos13.0" \
    -o voice voice.swift 2>/dev/null && echo "voice: built" \
    || echo "voice: not built, the Dot speaks through say"
fi

# Apple's language models (fm.swift): Foundation Models' on-device model (macOS 26+) for titles and
# the Dot's first words, and Private Cloud Compute (macOS 27+) where Apple lets this build use it.
# Optional: without it (or without Apple Intelligence) titles come from the agent's CLI as before.
if command -v swiftc >/dev/null 2>&1 && [ "$(uname -m)" = "arm64" ]; then
  # Private Cloud Compute is compiled in only when this SDK has it (macOS 27 SDK and newer).
  FM_SDK="$(xcrun --sdk macosx --show-sdk-path 2>/dev/null || true)"
  FM_PCC=""
  grep -rqs PrivateCloudComputeLanguageModel "$FM_SDK/System/Library/Frameworks/FoundationModels.framework/Versions" && FM_PCC="-D HAS_PCC"
  swiftc -O -swift-version 5 -target arm64-apple-macos26.0 $FM_PCC \
    -o fm fm.swift 2>/dev/null && echo "fm: built" \
    || echo "fm: not built (needs the macOS 27 SDK), titles use the agent's CLI"
fi

# Dictate anywhere (focusctx.swift, beta): reads which app and field the person is in (never the
# text) and types dictated words there. Optional: without it the shortcut says it cannot work.
if command -v swiftc >/dev/null 2>&1; then
  swiftc -O -swift-version 5 -target "$(uname -m)-apple-macos13.0" \
    -o focusctx focusctx.swift 2>/dev/null && echo "focusctx: built" \
    || echo "focusctx: not built, dictate anywhere is unavailable"
fi

# The others in a call (callsound.swift): what the Mac plays, for a meeting the person records (macOS
# 14.2+). Optional: without it Meetings hears the microphone only, and says so.
if command -v swiftc >/dev/null 2>&1; then
  swiftc -O -parse-as-library -swift-version 5 -target "$(uname -m)-apple-macos13.0" \
    -o callsound callsound.swift onlyours.swift 2>/dev/null && echo "callsound: built" \
    || echo "callsound: not built, Meetings hears the microphone only"
fi
