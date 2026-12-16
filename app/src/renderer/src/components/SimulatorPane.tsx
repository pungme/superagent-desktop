import { isMac } from '../lib/platform'
import { cmdKey, ctrlKey } from '../lib/platform'
import { useCallback, useEffect, useRef, useState } from 'react'
import { useStore } from '../state'

interface Device {
  udid: string
  name: string
  state: string
  runtime: string
}

interface Frame {
  url: string
  width: number
  height: number
}

/**
 * How long each streamed drag segment takes on the device. Short enough that
 * the picture keeps up with the pointer; not zero, because a swipe with no
 * duration is a teleport and iOS reads velocity to decide whether you flicked.
 */
const DRAG_SEGMENT_SECONDS = 0.03

/**
 * The screen's corner radius, as a share of the device's own width.
 *
 * A fixed pixel radius cannot be right: the mirror is drawn at whatever size
 * the pane allows, so 28px was too round when small and too square when large,
 * and wrong on an iPad either way. Real hardware measures roughly 55pt of
 * radius across a 393pt-wide iPhone, and about 18pt across an 820pt iPad;
 * older phones with a home button have square corners.
 */
function cornerShareOfWidth(width: number, height: number): number {
  if (!width || !height) return 0
  const aspect = Math.max(width, height) / Math.min(width, height)
  if (aspect >= 1.95) return 0.14 // notch / Dynamic Island iPhone
  if (aspect >= 1.6) return 0 // iPhone SE, 8 and older — square
  return 0.022 // iPad
}

/**
 * An iOS Simulator inside the app, beside the chat. Two ways to get it there:
 *
 *   mirror  the device streamed into the pane. Main prefers native/simfb, which
 *           reads the framebuffer straight out of CoreSimulator (~20fps while
 *           anything is moving, no permissions), and falls back to simctl
 *           screenshots (~2fps) if that helper isn't available.
 *   attach  Apple's window parked on top of the pane. Native speed and real
 *           touch, but it floats above the app rather than living inside it.
 *
 * Gestures go through baguette in every mode, and force an immediate grab in
 * mirror mode so the picture answers a touch straight away. Every iOS version
 * accepts them — see the note on `tappable`.
 */
export function SimulatorPane({
  visible = true,
  workspaceId,
  chatId,
  onClose,
  onNothingToShow,
  mini = false,
  bare = false,
  onAspect,
  onFloat
}: {
  visible?: boolean
  /** Shown small inside a split window: no Snip button over the little screen. */
  mini?: boolean
  /** The floating preview: just the screen, no toolbar (the float draws its own chrome). */
  bare?: boolean
  /** Shrink this pane into the floating preview. */
  onFloat?: () => void
  /** The device's screen size in points once known, so a float can be shaped like it. */
  onAspect?: (w: number, h: number) => void
  /** So the sidebar can say this project has a simulator attached. */
  workspaceId?: string
  /**
   * Which conversation this pane belongs to. Main keeps chat→device so the
   * phone can mirror the same simulator over the chat — the agent's tools
   * record their own opens, but a pane the USER opened must say so itself.
   */
  chatId?: string
  /** Put the pane away. Nothing else could: there was no ✕ here at all. */
  onClose?: () => void
  /**
   * This project has no simulator of its own to show — either nothing is
   * running, or what is running belongs to another session. The pane was
   * remembered per project and never expired, so a project that saw one once
   * reopened it forever and then adopted whichever device happened to be
   * booted. Better to close than to show someone else's phone.
   */
  onNothingToShow?: () => void
}): React.JSX.Element {
  const [devices, setDevices] = useState<Device[]>([])
  const [udid, setUdid] = useState<string | null>(null)
  const [frame, setFrame] = useState<Frame | null>(null)
  /**
   * The screen is embedded rather than streamed: a native layer showing the
   * device's own framebuffer, placed over this pane (main/sim-view.ts). `frame`
   * then carries only the size, in points, which is all the gestures need.
   */
  const [native, setNative] = useState(false)
  // Why the screen is streamed rather than embedded, while it is: the pane says
  // so, because a streamed picture looks the same and feels worse, and nobody
  // should have to guess which one they are looking at.
  const [streamWhy, setStreamWhy] = useState<{ why: string; retrying: boolean } | null>(null)
  const nativeRef = useRef(false)
  /**
   * The device takes live touches (Xcode 27's input service): a finger goes
   * down, moves and lifts as it happens, instead of being replayed as swipes.
   */
  const liveTouchRef = useRef(false)
  const touchBusyRef = useRef(false)
  const [busy, setBusy] = useState<string | null>(null)
  const [gone, setGone] = useState(false)
  /**
   * Bumped to restart the stream. The native helper exits when its device goes
   * away, and nothing else in the effect's inputs changes on the way back — so
   * without this, booting the device again leaves a frozen picture.
   */
  const [reload, setReload] = useState(0)
  const [canInput, setCanInput] = useState(true)
  /** Brief acknowledgement after copying the install command. */
  const [copied, setCopied] = useState(false)
  /** The device currently being shut down, so its row can say so. */
  const [shuttingDown, setShuttingDown] = useState<string | null>(null)
  const [picking, setPicking] = useState(false)
  const [typing, setTyping] = useState(false)
  // The pane always mirrors: it streams the framebuffer straight out of
  // CoreSimulator, needs no permissions, and doesn't fight for the real window.
  // When you actually want Apple's Simulator, the ↗ button opens it.
  /**
   * Where the last touch landed, in pixels within the stage — drawn at once.
   *
   * Pixels rather than a percentage of the picture: the picture is letterboxed
   * inside the stage (max-width/height, centred), while the ripple is
   * positioned against the stage. A percentage of one is not a percentage of
   * the other, so on any pane wider or taller than the phone the circle
   * appeared beside the finger rather than under it.
   */
  const [ripple, setRipple] = useState<{ x: number; y: number; id: number } | null>(null)
  const stageRef = useRef<HTMLDivElement>(null)
  /** The picture (an img when streamed) or the box the native screen sits over. */
  const shotRef = useRef<HTMLElement | null>(null)

  // --- In-place snip ----------------------------------------------------------
  // The same construction as the browser's: the picture freezes where it is
  // and a crosshair layer sits exactly over it, so you drag right on the phone.
  // There used to be a separate popup that lifted a still out of the pane and
  // centred it over everything — a second, brighter phone floating beside the
  // real one, offset from it, and you had to work out which one to drag on.
  const [snipping, setSnipping] = useState(false)
  /**
   * What the picture is frozen on while snipping: the frame at the moment the
   * snip began, swapped for a native-resolution still once one arrives (the
   * mirror's frames are downscaled for IPC; the crop deserves the real pixels).
   */
  const [snipStill, setSnipStill] = useState<string | null>(null)
  /** Where the picture sits in the stage, so the layer can cover exactly it. */
  const [snipBox, setSnipBox] = useState<{
    left: number
    top: number
    width: number
    height: number
  } | null>(null)
  const [snipRect, setSnipRect] = useState<{ x: number; y: number; w: number; h: number } | null>(
    null
  )
  const snipStartRef = useRef<{ x: number; y: number } | null>(null)
  const snipLayerRef = useRef<HTMLDivElement>(null)
  /** Bumped when a snip starts or ends, so a still that arrives late is dropped. */
  const snipSeq = useRef(0)
  const frameUrlRef = useRef<string | null>(null)
  const dragRef = useRef<{ x: number; y: number; at: number } | null>(null)
  /** Where the device has been dragged to so far, and where the pointer is now. */
  const sentRef = useRef<{ x: number; y: number } | null>(null)
  const latestRef = useRef<{ x: number; y: number; w: number; h: number } | null>(null)
  /**
   * ⌥-drag is a pinch, as in Simulator.app: a second finger mirrors yours
   * about the middle of the screen. Set while such a drag is down.
   */
  const pinchRef = useRef(false)
  /** A segment is in flight; the next one waits for its ack rather than piling up. */
  const draggingRef = useRef(false)
  const movedRef = useRef(false)
  // A finger that is down on the device right now: the device it went to, the
  // last point it was at, and whether it is a pinch. A touch:start sets it; the
  // matching touch:end MUST always follow, to THAT device, whatever has changed
  // in between — or the finger stays down and every tap after it is read as a
  // second finger (zoom, nothing, chaos). This record is how the end is
  // guaranteed; it is never gated behind the live conditions the start was.
  const fingerRef = useRef<{
    udid: string
    pinch: boolean
    at: { x: number; y: number; w: number; h: number }
  } | null>(null)
  const typeBuf = useRef<{ text: string; timer: ReturnType<typeof setTimeout> | null }>({
    text: '',
    timer: null
  })
  // Clear a pending type-flush on unmount, so a keystroke typed just before the
  // pane closes (✕ or a chat switch) doesn't fire input at a device whose pane is
  // gone, and doesn't setState on an unmounted component.
  useEffect(
    () => () => {
      if (typeBuf.current.timer) clearTimeout(typeBuf.current.timer)
    },
    []
  )

  useEffect(() => {
    frameUrlRef.current = frame?.url ?? null
  }, [frame])

  const endSnip = useCallback((): void => {
    snipSeq.current++
    snipStartRef.current = null
    setSnipping(false)
    setSnipStill(null)
    setSnipRect(null)
    setSnipBox(null)
  }, [])

  /** Measure the picture against the stage — the layer is positioned in the stage. */
  const placeSnip = useCallback((): void => {
    const shot = shotRef.current
    const stage = stageRef.current
    if (!shot || !stage) return
    const r = shot.getBoundingClientRect()
    const st = stage.getBoundingClientRect()
    if (!r.width || !r.height) return
    setSnipBox({ left: r.left - st.left, top: r.top - st.top, width: r.width, height: r.height })
  }, [])

  // The ✂ button on this pane and ⌘⇧S both arrive here, scoped to the workspace.
  useEffect(() => {
    const onStart = (e: Event): void => {
      const d = (e as CustomEvent<{ workspaceId?: string; source: string }>).detail
      if (d?.source !== 'sim' || d.workspaceId !== workspaceId) return
      if (!udid || (!frameUrlRef.current && !nativeRef.current)) return
      const seq = ++snipSeq.current
      // Keys go to the device while the picture has focus; not during a snip.
      shotRef.current?.blur()
      const begin = (still: string): void => {
        setSnipStill(still)
        setSnipRect(null)
        snipStartRef.current = null
        setSnipping(true)
      }
      // Streamed: freeze on the frame showing now. Embedded there is no frame
      // in the page to freeze on, so the snip starts once the still is here.
      if (frameUrlRef.current) begin(frameUrlRef.current)
      void window.cove.simScreenshot(udid).then((url) => {
        if (!url || seq !== snipSeq.current) return
        if (frameUrlRef.current) setSnipStill(url)
        else begin(url)
      })
    }
    window.addEventListener('cove:start-snip', onStart)
    return () => window.removeEventListener('cove:start-snip', onStart)
  }, [workspaceId, udid])
  useEffect(() => {
    if (!snipping) return
    placeSnip()
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') endSnip()
    }
    window.addEventListener('keydown', onKey)
    window.addEventListener('resize', placeSnip)
    return () => {
      window.removeEventListener('keydown', onKey)
      window.removeEventListener('resize', placeSnip)
    }
  }, [snipping, placeSnip, endSnip])
  const snipRel = (e: React.PointerEvent): { x: number; y: number } => {
    const box = snipLayerRef.current!.getBoundingClientRect()
    return {
      x: Math.max(0, Math.min(e.clientX - box.left, box.width)),
      y: Math.max(0, Math.min(e.clientY - box.top, box.height))
    }
  }
  const snipDown = (e: React.PointerEvent): void => {
    e.preventDefault()
    e.currentTarget.setPointerCapture(e.pointerId)
    const p = snipRel(e)
    snipStartRef.current = p
    setSnipRect({ x: p.x, y: p.y, w: 0, h: 0 })
  }
  const snipMove = (e: React.PointerEvent): void => {
    const st = snipStartRef.current
    if (!st) return
    const p = snipRel(e)
    setSnipRect({
      x: Math.min(st.x, p.x),
      y: Math.min(st.y, p.y),
      w: Math.abs(p.x - st.x),
      h: Math.abs(p.y - st.y)
    })
  }
  const snipUp = (): void => {
    const st = snipStartRef.current
    snipStartRef.current = null
    const rect = snipRect
    const layer = snipLayerRef.current
    const still = snipStill
    // A too-small box is a mis-click, not a selection.
    if (!st || !rect || rect.w < 6 || rect.h < 6 || !still || !layer) {
      endSnip()
      return
    }
    const layerW = layer.clientWidth
    const layerH = layer.clientHeight
    const img = new Image()
    img.onload = (): void => {
      // The still fills the layer (the picture's rect); selection → its pixels.
      const sx = img.naturalWidth / layerW
      const sy = img.naturalHeight / layerH
      const canvas = document.createElement('canvas')
      canvas.width = Math.max(1, Math.round(rect.w * sx))
      canvas.height = Math.max(1, Math.round(rect.h * sy))
      const ctx = canvas.getContext('2d')
      if (ctx) {
        ctx.drawImage(
          img,
          rect.x * sx,
          rect.y * sy,
          rect.w * sx,
          rect.h * sy,
          0,
          0,
          canvas.width,
          canvas.height
        )
        // Hand the crop to the active chat's composer (it listens and focuses).
        window.dispatchEvent(
          new CustomEvent('cove:attach-image', { detail: { url: canvas.toDataURL('image/png') } })
        )
      }
      endSnip()
    }
    img.onerror = endSnip
    img.src = still
  }

  const device = devices.find((d) => d.udid === udid)

  /**
   * Booted first, then alphabetical. simctl lists by runtime, so the device you
   * are actually running would otherwise sit somewhere down a list of dozens.
   */
  const menuDevices = [...devices].sort(
    (a, b) =>
      Number(b.state === 'Booted') - Number(a.state === 'Booted') || a.name.localeCompare(b.name)
  )

  /**
   * Where this pane remembers its device: per CONVERSATION. Devices belong to
   * conversations (main hands each its own), and a claim kept per project let
   * two conversations in one project share it — the pane in one showed the
   * other's simulator, told main that was its device, and its agent then
   * built onto someone else's phone. The project key is only for a pane
   * without a conversation.
   */
  const claimKey = chatId
    ? `cove.simDevice:${workspaceId}:${chatId}`
    : `cove.simDevice:${workspaceId}`
  const rememberDevice = useCallback(
    (udid: string): void => {
      if (workspaceId) localStorage.setItem(claimKey, udid)
      localStorage.setItem('cove.simDevice', udid)
    },
    [workspaceId, claimKey]
  )

  useEffect(() => {
    if (frame?.width && frame?.height) onAspect?.(frame.width, frame.height)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [frame?.width, frame?.height])

  const refresh = useCallback(async (): Promise<Device[]> => {
    const list = await window.cove.simList()
    setDevices(list)
    return list
  }, [])

  useEffect(() => {
    // A different conversation: start over, so nothing of the last one's
    // device carries across while this one's is found.
    setUdid(null)
    setFrame(null)
    setGone(false)
    let alive = true
    void Promise.all([refresh(), chatId ? window.cove.simForChat?.(chatId) : null]).then(
      ([list, held]) => {
        if (!alive) return
        // Only a device THIS conversation has a claim to: the one main holds for
        // it, or one picked or used here. (Never "whatever is booted", and never
        // another conversation's: that showed, and then drove, the wrong phone.)
        const mine = held || localStorage.getItem(claimKey)
        // Show the claimed device while it's Booted OR still Booting — the agent
        // may have just launched it and it isn't 'Booted' yet; the frame stream
        // picks it up once it's up. Requiring 'Booted' exactly is what flashed the
        // pane open then shut. A Shutdown device (a stale claim) still closes.
        const claimed = mine
          ? list.find((d) => d.udid === mine && (d.state === 'Booted' || d.state === 'Booting'))
          : undefined
        if (claimed) setUdid(claimed.udid)
        else onNothingToShow?.()
      }
    )
    void window.cove.simHasInput().then(setCanInput)
    return () => {
      alive = false
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [refresh, chatId, claimKey])

  /**
   * A pane without a device keeps an eye out for its own. The claim can point
   * at a device that is mid-reboot when the pane opens (the agent restarting
   * it, or switching between devices from the terminal), and the pane then sat
   * on "Choose a simulator" for good. Take it back once it is running again.
   */
  useEffect(() => {
    if (udid) return
    const t = setInterval(() => {
      const mine = localStorage.getItem(claimKey)
      if (!mine) return
      void refresh().then((list) => {
        const back = list.find(
          (d) => d.udid === mine && (d.state === 'Booted' || d.state === 'Booting')
        )
        if (back) {
          setFrame(null)
          setGone(false)
          setUdid(back.udid)
        }
      })
    }, 3000)
    return () => clearInterval(t)
  }, [udid, claimKey, refresh])

  /**
   * Follow the agent onto whatever device it just used.
   *
   * The pane kept showing the device you last picked while the agent booted and
   * launched onto a different one — so you sat watching another app's screen
   * wondering where yours had gone. Whatever it just acted on is what you want
   * to see.
   */
  useEffect(() => {
    return window.cove.onOpenSimulator?.((p) => {
      // Only follow sim events for THIS workspace — a background project booting a
      // device must not swap the phone on the pane you're actually watching.
      if (p.workspaceId !== workspaceId) return
      // And only this conversation's agent: another conversation in the same
      // project booting its own device is not a reason to swap this pane.
      if (chatId && p.chatId && p.chatId !== chatId) return
      if (!p.udid || p.udid === udid) return
      rememberDevice(p.udid)
      setFrame(null)
      setGone(false)
      setUdid(p.udid)
    })
  }, [udid, workspaceId, chatId, rememberDevice])

  /**
   * Tell the sidebar whether a simulator is really attached here.
   *
   * "The pane was open once" is not the same thing: it is remembered per
   * project, so a phone showed against a project whose simulator had long
   * since been shut down. A device selected and still answering is the honest
   * signal, and it goes away with the pane.
   */
  const reportSim = useStore((s) => s.setSimOpen)
  useEffect(() => {
    if (!workspaceId) return
    reportSim(workspaceId, Boolean(udid) && !gone)
    return () => reportSim(workspaceId, false)
  }, [workspaceId, udid, gone, reportSim])

  /**
   * Whatever this pane ends up showing is this project's claim from now on.
   * Set here rather than only where a device is chosen, so a pane that is
   * already open records itself without waiting for the next agent action.
   */
  useEffect(() => {
    if (udid && workspaceId) rememberDevice(udid)
  }, [udid, workspaceId, rememberDevice])

  // Keep main pointed at whatever this pane is showing: the agent's simctl
  // tools said "booted", which with two simulators running would install and
  // launch on whichever one simctl picked — not the one you are watching.
  // Only a pane on screen says which device is "current": with several chats
  // mounted (a split, or busy ones kept alive) a hidden pane must not claim it.
  useEffect(() => {
    if (visible) void window.cove.simSetCurrent?.(udid)
  }, [udid, visible])

  // Tell main (and through it, the phone) that this chat is showing this
  // device. Open only — hiding the pane by switching chats must not tear the
  // mirror off the phone; a real close goes through onClose in WorkspaceView.
  useEffect(() => {
    if (udid && chatId) void window.cove.simNoteOpen?.(chatId, udid)
  }, [udid, chatId])

  // Frames only while this pane is on screen — a background stream would keep
  // shelling out to simctl for a picture nobody is looking at.
  //
  // Embedded first: the device's own framebuffer as a native layer, nothing
  // encoded or sent. The stream is the fallback for a Mac where that cannot
  // load (an Xcode whose private frameworks moved).
  useEffect(() => {
    if (!udid || !visible) return
    setGone(false)
    let alive = true
    let streaming = false
    let offFrame: (() => void) | null = null
    let offSize: (() => void) | null = null
    const offGone = window.cove.onSimGone(udid, () => {
      nativeRef.current = false
      setNative(false)
      setGone(true)
    })
    let retry: ReturnType<typeof setTimeout> | null = null
    const stream = (): void => {
      if (streaming) return
      streaming = true
      let framed = false
      offFrame = window.cove.onSimFrame(udid, (f) => {
        setFrame(f)
        setGone(false)
        // The first frame is proof the screen exists: embed now, not when the
        // retry timer next comes round. Most "streaming" was this gap.
        if (!framed) {
          framed = true
          if (retry) clearTimeout(retry)
          retry = setTimeout(attach, 50)
        }
      })
      window.cove.simStreamStart(udid, 2)
    }
    const unstream = (): void => {
      if (!streaming) return
      streaming = false
      offFrame?.()
      offFrame = null
      window.cove.simStreamStop(udid)
    }
    // A device still booting has no screen to embed yet. Stream meanwhile and
    // keep trying to embed — for as long as the pane is open. This used to give
    // up after sixty tries (about two and a half minutes), which an agent's
    // build-and-install on a fresh device regularly outlasts, and then streamed
    // for the rest of the session. The embed is the product; the stream is the
    // wait. Even a module that would not load is asked again, slowly: an Xcode
    // update mid-session can fix it.
    let tries = 0
    const attach = (): void => {
      void window.cove.simViewAttach(udid).then((r) => {
        if (!alive) {
          if (r.ok) window.cove.simViewDetach(udid)
          return
        }
        if (!r.ok) {
          if (tries === 0)
            console.warn('[sim] embedding the screen failed, streaming meanwhile:', r.error)
          stream()
          tries += 1
          setStreamWhy({ why: r.error, retrying: true })
          const wait =
            r.error === 'simview is not available'
              ? 10_000
              : tries < 10
                ? 1000
                : tries < 60
                  ? 3000
                  : 5000
          retry = setTimeout(attach, wait)
          return
        }
        setStreamWhy(null)
        unstream()
        embedded(r)
      })
    }
    const embedded = (r: { width: number; height: number }): void => {
      nativeRef.current = true
      // Open the direct line now, so the first touch already uses it.
      void window.cove.simInputDirect?.(udid, { type: 'hello' })
      setNative(true)
      setFrame({ url: '', width: r.width, height: r.height })
      // A foldable switching screens changes the size the gestures map onto.
      offSize = window.cove.onSimViewSize(udid, (sz) =>
        setFrame({ url: '', width: sz.width, height: sz.height })
      )
    }
    attach()
    // Live touch — a finger down, moved and lifted as it happens — needs the
    // device's input daemon, which says no for a while on a device still
    // booting. This used to be asked once, as the pane mounted: a pane opened
    // the moment an agent booted the device stayed on whole swipes and
    // tap-on-release for the rest of the session, and every drag lagged a
    // segment behind the hand. Ask again until it says yes.
    let hidTimer: ReturnType<typeof setTimeout> | null = null
    let hidTries = 0
    const askHid = (): void => {
      void window.cove.simHidReady(udid).then((ok) => {
        if (!alive) return
        liveTouchRef.current = ok
        if (!ok && ++hidTries < 120) hidTimer = setTimeout(askHid, hidTries < 15 ? 1000 : 3000)
      })
    }
    askHid()
    return () => {
      alive = false
      if (retry) clearTimeout(retry)
      if (hidTimer) clearTimeout(hidTimer)
      offGone()
      offFrame?.()
      offSize?.()
      if (streaming) window.cove.simStreamStop(udid)
      window.cove.simViewDetach(udid)
      nativeRef.current = false
      liveTouchRef.current = false
      setNative(false)
      setStreamWhy(null)
    }
  }, [udid, visible, reload])

  // Anything baguette can drive is tappable. There used to be an iOS 26+ gate
  // here, on the belief that older runtimes silently ignored input — measured
  // against 18.6 and that is simply not true: taps land and the screen reacts.
  // The gate was disabling a working feature on every older simulator.
  const tappable = canInput

  /** Rendered position → device points, which is what the injector expects. */
  const toDevice = (e: {
    clientX: number
    clientY: number
  }): { x: number; y: number; w: number; h: number } | null => {
    const box = shotRef.current
    const size = frame
    if (!box || !size) return null
    const r = box.getBoundingClientRect()
    if (!r.width || !r.height) return null
    // Fractions of the box as drawn, whichever way up it is.
    const u = (e.clientX - r.left) / r.width
    const v = (e.clientY - r.top) / r.height
    // Turned, the box on screen is the frame on its side: undo the quarter turn
    // so the device is tapped where the picture was actually pointed at. Get
    // this wrong and every tap lands somewhere else entirely, which is worse
    // than not being able to rotate at all.
    const fu = orientation === 'left' ? v : orientation === 'right' ? 1 - v : u
    const fv = orientation === 'left' ? 1 - u : orientation === 'right' ? u : v
    return {
      x: Math.round(fu * size.width),
      y: Math.round(fv * size.height),
      w: size.width,
      h: size.height
    }
  }

  /**
   * Input for the device. With the screen embedded, straight to the
   * simulator-input process, so a finger never waits behind main; otherwise
   * (or before that line is up) through main as before.
   */
  const simInput = useCallback(
    async (action: Record<string, unknown>): Promise<{ ok: boolean; error?: string }> => {
      if (!udid) return { ok: false, error: 'no device' }
      if (nativeRef.current) {
        const direct = await window.cove.simInputDirect?.(udid, action)
        if (direct) return direct
      }
      return window.cove.simInput(udid, action)
    },
    [udid]
  )

  /** Send to a NAMED device, not necessarily the one on screen: a finger put
   *  down on device A must be lifted from device A even if the pane has since
   *  followed the agent to device B. */
  const sendTo = useCallback((toUdid: string, action: Record<string, unknown>): void => {
    void (async () => {
      const direct = await window.cove.simInputDirect?.(toUdid, action)
      if (!direct) await window.cove.simInput(toUdid, action)
    })().catch(() => {})
  }, [])

  /** Lift the finger if one is down. Exactly one end per start, always. */
  const liftFinger = useCallback((): void => {
    const f = fingerRef.current
    if (!f) return
    fingerRef.current = null
    sendTo(f.udid, {
      type: 'touch',
      phase: 'end',
      x: f.at.x,
      y: f.at.y,
      ...(f.pinch ? mirrored(f.at) : {}),
      width: f.at.w,
      height: f.at.h
    })
  }, [sendTo])

  // If the pane goes away, or follows the agent to another device, with a
  // finger still down, lift it from the device it is on. Never leave one stuck.
  useEffect(() => liftFinger, [udid, liftFinger])

  /** The second finger of a ⌥-drag pinch: yours, mirrored about the middle. */
  const mirrored = (p: {
    x: number
    y: number
    w: number
    h: number
  }): { x2: number; y2: number } => ({ x2: p.w - p.x, y2: p.h - p.y })

  /** Carry a held finger to wherever the pointer has got to, one move at a time. */
  const pumpTouch = useCallback(async (): Promise<void> => {
    if (touchBusyRef.current || !udid) return
    touchBusyRef.current = true
    try {
      for (;;) {
        const from = sentRef.current
        const to = latestRef.current
        // Lifted: the end has been sent, and nothing may follow it.
        if (!dragRef.current || !from || !to || (to.x === from.x && to.y === from.y)) break
        sentRef.current = { x: to.x, y: to.y }
        if (fingerRef.current) fingerRef.current.at = to
        await simInput({
          type: 'touch',
          phase: 'move',
          x: to.x,
          y: to.y,
          ...(pinchRef.current ? mirrored(to) : {}),
          width: to.w,
          height: to.h
        })
      }
    } finally {
      touchBusyRef.current = false
    }
  }, [udid])

  /**
   * A pinch on the trackpad is a pinch on the device. Chromium reports one as
   * wheel events with Ctrl held; each changes the spread between two fingers
   * either side of the pointer, and they lift once the pinch stops.
   */
  const pinchGesture = useRef<{
    at: { x: number; y: number; w: number; h: number }
    spread: number
    end: ReturnType<typeof setTimeout> | null
  } | null>(null)
  useEffect(() => {
    const el = shotRef.current
    if (!el || !udid) return
    const fingers = (g: NonNullable<typeof pinchGesture.current>): Record<string, number> => ({
      x: g.at.x - g.spread,
      y: g.at.y,
      x2: g.at.x + g.spread,
      y2: g.at.y,
      width: g.at.w,
      height: g.at.h
    })
    const onWheel = (e: WheelEvent): void => {
      if (!ctrlKey(e) || !liveTouchRef.current || !tappable) return
      e.preventDefault()
      let g = pinchGesture.current
      if (!g) {
        const at = toDevice(e)
        if (!at) return
        g = { at, spread: at.w * 0.12, end: null }
        pinchGesture.current = g
        void simInput({ type: 'touch', phase: 'start', ...fingers(g) })
      }
      g.spread = Math.max(8, Math.min(g.at.w * 0.48, g.spread * Math.exp(-e.deltaY * 0.01)))
      void simInput({ type: 'touch', phase: 'move', ...fingers(g) })
      if (g.end) clearTimeout(g.end)
      const done = g
      g.end = setTimeout(() => {
        pinchGesture.current = null
        void simInput({ type: 'touch', phase: 'end', ...fingers(done) })
      }, 160)
    }
    el.addEventListener('wheel', onWheel, { passive: false })
    return () => el.removeEventListener('wheel', onWheel)
  })

  const onDown = (e: React.PointerEvent): void => {
    const p = toDevice(e)
    // A real finger: down now, moved as the pointer moves, up when it lifts —
    // so a hold is a hold and a drag follows the hand, with no replaying.
    pinchRef.current = !!p && liveTouchRef.current && e.altKey
    if (p && liveTouchRef.current && udid && tappable) {
      // A finger still down from a previous gesture whose up was missed: lift
      // it before this one goes down, so the device never sees two at once.
      if (fingerRef.current) liftFinger()
      fingerRef.current = { udid, pinch: pinchRef.current, at: p }
      void simInput({
        type: 'touch',
        phase: 'start',
        x: p.x,
        y: p.y,
        ...(pinchRef.current ? mirrored(p) : {}),
        width: p.w,
        height: p.h
      })
    }
    if (p) {
      dragRef.current = { x: p.x, y: p.y, at: Date.now() }
      sentRef.current = { x: p.x, y: p.y }
      latestRef.current = p
      movedRef.current = false
      // Keep receiving moves even if the pointer leaves the picture mid-drag.
      e.currentTarget.setPointerCapture?.(e.pointerId)
    }
    shotRef.current?.focus()
    // The next frame is up to a second away, so acknowledge the touch here.
    // Without this the mirror feels dead for the moment after a tap, however
    // fast the gesture actually reaches the device.
    const stage = stageRef.current
    if (stage && tappable) {
      const r = stage.getBoundingClientRect()
      setRipple({ x: e.clientX - r.left, y: e.clientY - r.top, id: Date.now() })
    }
  }

  /**
   * Move the device to wherever the pointer has got to, one segment at a time.
   *
   * baguette has no touch-down/move/up — only whole swipes — so a drag used to
   * be sent in one piece on release, and the screen sat still until you let go.
   * Sending a short swipe per step follows the finger instead. The next segment
   * waits for the previous one's ack, so this paces itself to whatever the
   * device can take rather than queueing up a backlog behind your hand.
   */
  const pumpDrag = useCallback(async (): Promise<void> => {
    if (draggingRef.current || !udid || !tappable) return
    draggingRef.current = true
    try {
      // Catch up to the pointer, one segment at a time. Looping rather than
      // recursing also means a finger lifted mid-flight still gets its last
      // segment sent: onUp records the final position and the next turn of the
      // loop carries the device there.
      for (;;) {
        const from = sentRef.current
        const to = latestRef.current
        if (!from || !to) break
        // Below a few points it is a tremor, not a drag.
        if (Math.hypot(to.x - from.x, to.y - from.y) < 6) break
        sentRef.current = { x: to.x, y: to.y }
        await simInput({
          type: 'swipe',
          x: from.x,
          y: from.y,
          toX: to.x,
          toY: to.y,
          width: to.w,
          height: to.h,
          // A segment is one step of a drag, not a flick: baguette's 0.25s
          // default was spent entirely on lag behind the pointer.
          duration: DRAG_SEGMENT_SECONDS
        })
      }
    } finally {
      draggingRef.current = false
    }
  }, [udid, tappable])

  const onMove = (e: React.PointerEvent): void => {
    if (!dragRef.current) return
    const p = toDevice(e)
    if (!p) return
    latestRef.current = p
    if (liveTouchRef.current) {
      void pumpTouch()
      return
    }
    const start = dragRef.current
    if (!movedRef.current && Math.hypot(p.x - start.x, p.y - start.y) > 12) movedRef.current = true
    if (movedRef.current) void pumpDrag()
  }

  const onUp = (e: React.PointerEvent): void => {
    if (liveTouchRef.current || fingerRef.current) {
      // Record where it lifted, then lift — always, whatever tappable/udid/the
      // frame are doing now. A dropped end is a stuck finger.
      const p = toDevice(e) ?? latestRef.current
      if (p && fingerRef.current) fingerRef.current.at = p
      dragRef.current = null
      movedRef.current = false
      pinchRef.current = false
      liftFinger()
      return
    }
    const start = dragRef.current
    const p = toDevice(e)
    dragRef.current = null
    const dragged = movedRef.current
    movedRef.current = false
    if (!start || !p || !udid || !tappable) return
    const held = Date.now() - start.at
    if (dragged) {
      // Finish where the finger actually left off — the last segment may still
      // have been in flight when the pointer came up.
      latestRef.current = p
      void pumpDrag()
      return
    }
    void simInput({
      type: 'tap',
      x: start.x,
      y: start.y,
      width: p.w,
      height: p.h,
      // A held press is how you get context menus and app wobble.
      ...(held > 500 ? { duration: Math.min(2, held / 1000) } : {})
    })
  }

  /**
   * Typing. Printable characters are buffered for a moment and sent as one
   * string — a round trip per keystroke would lag badly behind a fast typist —
   * while keys with meaning (Enter, Backspace, arrows) go straight through.
   */
  const flushTyping = useCallback((): void => {
    const { text } = typeBuf.current
    typeBuf.current = { text: '', timer: null }
    if (text && udid) void simInput({ type: 'text', text })
  }, [udid])

  const onKeyDown = (e: React.KeyboardEvent): void => {
    if (!udid || !tappable) return
    // Cmd/Ctrl+V pastes the Mac clipboard into the focused field on the device
    // — typed through as text, since the mirror has no real pasteboard bridge.
    if ((cmdKey(e) || ctrlKey(e)) && (e.key === 'v' || e.key === 'V')) {
      e.preventDefault()
      flushTyping()
      void navigator.clipboard.readText().then((text) => {
        if (text && udid) simInput({ type: 'text', text })
      })
      return
    }
    // Simulator.app's own: ⌘⇧H Home, ⌘L lock, ⌘← / ⌘→ turn the device.
    if (cmdKey(e) && !ctrlKey(e) && !e.altKey) {
      const k = e.key.toLowerCase()
      const turnTo =
        e.key === 'ArrowLeft'
          ? orientation === 'right'
            ? 'portrait'
            : 'left'
          : e.key === 'ArrowRight'
            ? orientation === 'left'
              ? 'portrait'
              : 'right'
            : null
      if (e.shiftKey && k === 'h') {
        e.preventDefault()
        void simInput({ type: 'press', button: 'home' })
        return
      }
      if (!e.shiftKey && k === 'l') {
        e.preventDefault()
        void simInput({ type: 'press', button: 'lock' })
        return
      }
      if (turnTo && !e.shiftKey) {
        e.preventDefault()
        turn(turnTo)
        return
      }
      return // the rest are Superagent's (⌘K, ⌘W…)
    }
    const mods = [ctrlKey(e) && 'control', e.altKey && 'option', e.shiftKey && 'shift'].filter(
      Boolean
    ) as string[]
    const named: Record<string, string> = {
      Enter: 'Enter',
      Backspace: 'Backspace',
      Tab: 'Tab',
      Escape: 'Escape',
      ArrowUp: 'ArrowUp',
      ArrowDown: 'ArrowDown',
      ArrowLeft: 'ArrowLeft',
      ArrowRight: 'ArrowRight',
      Delete: 'Delete',
      Home: 'Home',
      End: 'End',
      PageUp: 'PageUp',
      PageDown: 'PageDown'
    }
    if (named[e.key]) {
      e.preventDefault()
      flushTyping()
      // With Shift, Option or Control held: selecting, jumping by word…
      void simInput({ type: 'key', code: named[e.key], modifiers: mods })
      return
    }
    // ⌃ or ⌥ with a key is a shortcut, not a character: the key itself, held.
    // (⌥ alone types accented characters on a Mac; those come through as text.)
    if (
      ctrlKey(e) &&
      /^(Key|Digit)|^(Minus|Equal|Bracket|Backslash|Semicolon|Quote|Backquote|Comma|Period|Slash)/.test(
        e.code
      )
    ) {
      e.preventDefault()
      flushTyping()
      void simInput({ type: 'key', code: e.code, modifiers: mods })
      return
    }
    if (ctrlKey(e)) return
    if (e.key.length !== 1) return
    e.preventDefault()
    setTyping(true)
    typeBuf.current.text += e.key
    if (typeBuf.current.timer) clearTimeout(typeBuf.current.timer)
    typeBuf.current.timer = setTimeout(() => {
      flushTyping()
      setTyping(false)
    }, 160)
  }

  const choose = async (d: Device): Promise<void> => {
    setPicking(false)
    rememberDevice(d.udid)
    setUdid(d.udid)
    setFrame(null)
    if (d.state !== 'Booted') {
      setBusy(`Booting ${d.name}…`)
      await window.cove.simBoot(d.udid)
      setBusy(null)
    }
    await refresh()
  }

  /**
   * Shut a device down from the picker. If it was the one on screen, move to
   * another running one rather than sitting on a frozen last frame — and if
   * there is none, fall back to the empty state instead of the "stopped
   * responding" warning, which would be wrong for something you just did.
   */
  const shutdown = async (d: Device): Promise<void> => {
    // Shutting a device down takes a few seconds and used to look like nothing
    // had happened: the message went to the empty state, which a live picture
    // is covering, so the only clue was the picture eventually freezing.
    setShuttingDown(d.udid)
    setBusy(`Shutting down ${d.name}…`)
    const started = Date.now()
    await window.cove.simShutdown(d.udid)
    const list = await refresh()
    // A device that goes down in 300ms would otherwise flash the message too
    // briefly to read, which is indistinguishable from nothing happening.
    const shown = Date.now() - started
    if (shown < 700) await new Promise((r) => setTimeout(r, 700 - shown))
    setBusy(null)
    setShuttingDown(null)
    if (d.udid !== udid) return
    setGone(false)
    setFrame(null)
    const next = list.find((x) => x.state === 'Booted' && x.udid !== d.udid)
    setUdid(next?.udid ?? null)
    if (next) rememberDevice(next.udid)
    else {
      localStorage.removeItem(claimKey)
      localStorage.removeItem('cove.simDevice')
      setPicking(true)
    }
  }

  /**
   * Which way the device is turned.
   *
   * Nothing reports this back: the framebuffer stays portrait-shaped whatever
   * the device is doing, and iOS composites the rotated interface into it — so
   * a landscape iPad arrives here as a portrait picture lying on its side. The
   * pane remembers what it asked for, turns the picture back up the right way,
   * and unwinds the rotation again for every tap.
   */
  const [orientation, setOrientation] = useState<'portrait' | 'left' | 'right'>(() => {
    const saved = udid ? localStorage.getItem(`cove.simOrientation:${udid}`) : null
    return saved === 'left' || saved === 'right' ? saved : 'portrait'
  })
  useEffect(() => {
    const saved = udid ? localStorage.getItem(`cove.simOrientation:${udid}`) : null
    setOrientation(saved === 'left' || saved === 'right' ? saved : 'portrait')
  }, [udid])
  // The device on screen now, for work that finishes after it may have changed.
  const udidRef = useRef(udid)
  useEffect(() => {
    udidRef.current = udid
  }, [udid])
  // Follow the device rather than trust the last button press: the agent, an
  // app, or unfolding a Duo turns it without the pane knowing. Checked when a
  // device (or a switched screen) first shows, then now and then.
  const hasFrame = !!frame
  useEffect(() => {
    if (!udid || !hasFrame) return
    let alive = true
    const check = (): void => {
      void window.cove.simOrientation?.(udid).then((o) => {
        if (!alive || !o) return
        setOrientation(o)
        localStorage.setItem(`cove.simOrientation:${udid}`, o)
      })
    }
    check()
    const t = setInterval(check, 8000)
    return () => {
      alive = false
      clearInterval(t)
    }
  }, [udid, hasFrame, frame?.width, frame?.height])
  /**
   * A foldable has two screens; the smaller lit means it is folded. Asked when
   * a device first shows and whenever the picture changes size (a fold swaps
   * the screen being shown), so the button always says what it would do.
   */
  const [screens, setScreens] = useState<{ width: number; height: number; lit: boolean }[]>([])
  const [folding, setFolding] = useState(false)
  useEffect(() => {
    if (!udid || !hasFrame) return
    let alive = true
    void window.cove.simScreens?.(udid).then((s) => {
      if (alive) setScreens(s ?? [])
    })
    return () => {
      alive = false
    }
  }, [udid, hasFrame, frame?.width, frame?.height])
  const foldable = screens.length > 1
  const area = (s: { width: number; height: number }): number => s.width * s.height
  const outer = foldable ? [...screens].sort((a, b) => area(a) - area(b))[0] : null
  const folded = Boolean(outer?.lit)
  const toggleFold = async (): Promise<void> => {
    if (!udid) return
    setFolding(true)
    const res = await window.cove.simFold(udid, folded ? 180 : 0)
    setFolding(false)
    if (!res.ok) {
      setBusy(res.error ?? 'Could not fold the device.')
      setTimeout(() => setBusy(null), 6000)
      return
    }
    setScreens(await window.cove.simScreens(udid))
  }
  const landscape = orientation !== 'portrait'
  /**
   * How big to draw a turned picture.
   *
   * A rotation is a paint-time transform: the browser still lays the image out
   * at its unrotated size, so `max-width: 100%` constrains the wrong edge and
   * the device hangs out of the pane. Turned, an image drawn w × h covers h × w
   * of the stage — so the scale is whichever of the two fits, and the size is
   * set explicitly.
   */
  const [stageBox, setStageBox] = useState<{ w: number; h: number } | null>(null)
  useEffect(() => {
    const stage = stageRef.current
    if (!stage) return
    const measure = (): void => {
      const r = stage.getBoundingClientRect()
      // A measurement of 0×0 means the pane wasn't actually laid out yet (a
      // hidden ancestor, a frame still loading) — recording it anyway left
      // turnedSize permanently null forever after, since ResizeObserver only
      // fires again on a REAL size change, and a stage that starts and stays
      // the same size never sends one. Rotating to landscape then drew the
      // device unrotated, letterboxed portrait-shaped in a landscape pane.
      if (!r.width || !r.height) return
      setStageBox({ w: r.width, h: r.height })
    }
    measure()
    const ro = new ResizeObserver(measure)
    ro.observe(stage)
    return () => ro.disconnect()
    // Re-measure whenever landscape engages or a frame first arrives too —
    // belt and suspenders for the same failure mode: a mount-time 0×0 read
    // that never gets a follow-up ResizeObserver callback to correct it.
    // `!!frame`, not `frame` — a new frame lands many times a second and
    // would tear the observer down and rebuild it on every one otherwise.
  }, [landscape, !!frame])
  const turnedSize = ((): { width: number; height: number } | null => {
    if (!landscape || !frame || !stageBox || !stageBox.w || !stageBox.h) return null
    const pad = 20
    const s = Math.min((stageBox.w - pad) / frame.height, (stageBox.h - pad) / frame.width)
    if (!(s > 0)) return null
    return { width: Math.round(frame.width * s), height: Math.round(frame.height * s) }
  })()
  /**
   * How big to draw the embedded screen upright. An img sizes itself from its
   * pixels; the box the native layer sits over has none, so it is fitted to the
   * stage here (the stage's padding is 10px each side and 18px under).
   */
  const fitSize = ((): { width: number; height: number } | null => {
    if (!frame || !stageBox || !stageBox.w || !stageBox.h) return null
    const s = Math.min((stageBox.w - 20) / frame.width, (stageBox.h - 28) / frame.height)
    if (!(s > 0)) return null
    return { width: Math.round(frame.width * s), height: Math.round(frame.height * s) }
  })()

  // Anything HTML that has to be seen over the screen. A native layer is drawn
  // above the whole page, so it steps aside for these, as the browser's does.
  const overlayOpen = useStore((s) => s.overlayCount > 0)
  const nativeShown = native && visible && !overlayOpen && !snipStill && !picking && !gone

  /** Put the native screen exactly over its box, turned the way the box is. */
  const lastBounds = useRef('')
  const syncNative = useCallback((): void => {
    const el = shotRef.current
    if (!udid || !nativeRef.current || !el || !frame) return
    const r = el.getBoundingClientRect()
    if (!r.width || !r.height) return
    const rotation = orientation === 'left' ? 90 : orientation === 'right' ? -90 : 0
    // The corner is a share of the upright width: on its side that is the box's height.
    const radius = cornerShareOfWidth(frame.width, frame.height) * (rotation ? r.height : r.width)
    const key = `${r.left},${r.top},${r.width},${r.height},${radius},${rotation}`
    if (key === lastBounds.current) return
    lastBounds.current = key
    window.cove.simViewBounds(
      udid,
      { x: r.left, y: r.top, width: r.width, height: r.height },
      radius,
      rotation
    )
  }, [udid, frame, orientation])
  useEffect(() => {
    if (!native || !udid) return
    lastBounds.current = ''
    syncNative()
    // Layout settles over a frame or two; and a pane can MOVE without resizing
    // (the desk divider, a panel opening beside it), which no observer reports.
    // A cheap check twice a second catches what the rest miss.
    const raf = requestAnimationFrame(() => requestAnimationFrame(syncNative))
    const ro = new ResizeObserver(syncNative)
    if (stageRef.current) ro.observe(stageRef.current)
    if (shotRef.current) ro.observe(shotRef.current)
    window.addEventListener('resize', syncNative)
    // Split view moving this window, every frame while it glides.
    window.addEventListener('cove:layout-moved', syncNative)
    const t = setInterval(syncNative, 500)
    return () => {
      cancelAnimationFrame(raf)
      ro.disconnect()
      window.removeEventListener('resize', syncNative)
      window.removeEventListener('cove:layout-moved', syncNative)
      clearInterval(t)
    }
  }, [native, udid, syncNative, fitSize?.width, fitSize?.height, turnedSize?.width])
  useEffect(() => {
    if (!native || !udid) return
    // Placed before it shows, so it never flashes at an old spot.
    if (nativeShown) {
      lastBounds.current = ''
      syncNative()
    }
    window.cove.simViewVisible(udid, nativeShown)
  }, [native, udid, nativeShown, syncNative])

  const turn = (next: 'portrait' | 'left' | 'right'): void => {
    if (!udid) return
    // Turned at once for the feel of it, except on an unfolded foldable, which
    // is known not to turn: there the picture waits for the device's answer
    // rather than flipping onto its side and back.
    if (!(foldable && !folded)) {
      setOrientation(next)
      localStorage.setItem(`cove.simOrientation:${udid}`, next)
    }
    const asked = udid
    void simInput({
      type: 'orientation',
      value:
        next === 'portrait' ? 'portrait' : next === 'left' ? 'landscape-left' : 'landscape-right'
    }).then(async () => {
      // Not every device turns when asked: an unfolded iPhone Duo stays as it
      // is, and the app on screen may not allow it. The picture was turned on
      // the strength of the request, so ask the device which way it really
      // is, soon, instead of drawing it on its side until the next routine
      // check eight seconds later.
      for (const wait of [700, 1500]) {
        await new Promise((r) => setTimeout(r, wait))
        if (udidRef.current !== asked) return
        const real = await window.cove.simOrientation?.(asked)
        if (!real || udidRef.current !== asked) continue
        setOrientation(real)
        localStorage.setItem(`cove.simOrientation:${asked}`, real)
        if (real === next || (real !== 'portrait' && next !== 'portrait')) return
      }
      setBusy(`${device?.name ?? 'This simulator'} did not turn. It stays this way round here.`)
      setTimeout(() => setBusy(null), 5000)
    })
  }

  const hardware = (button: string, title: string, glyph: string): React.JSX.Element => (
    <button
      className="sim-btn sim-hw"
      title={title}
      disabled={!udid || !tappable}
      onClick={() => udid && void simInput({ type: 'press', button })}
    >
      {glyph}
    </button>
  )

  // Percentages, so the corner keeps its proportions at every size the pane
  // draws. The second value is the same physical radius expressed against the
  // height, which is what keeps it circular rather than an ellipse on a tall
  // screen. Shared by the picture and the snip layer that covers it.
  const screenRadius = ((): string | number => {
    if (!frame) return 0
    const rx = cornerShareOfWidth(frame.width, frame.height) * 100
    if (!rx) return 0
    return `${rx.toFixed(2)}% / ${(rx * (frame.width / frame.height)).toFixed(2)}%`
  })()

  // Windows / Linux: no Xcode, so no simulator. Say so in the pane, never an error.
  if (!isMac)
    return (
      <div className="sim-pane sim-mac-only" data-testid="sim-mac-only">
        <div className="sim-mac-only-box">
          <strong>The iOS Simulator needs a Mac</strong>
          <p>
            It runs on Apple&apos;s Xcode, which is only on macOS. Everything else here, chats,
            the browser, the Conductor and routines, works on this computer.
          </p>
        </div>
      </div>
    )

  return (
    <div className={`sim-pane${bare ? ' sim-pane-bare' : ''}`}>
      <div className="sim-toolbar">
        <button className="sim-device" onClick={() => setPicking((v) => !v)}>
          <span className={`sim-dot ${device?.state === 'Booted' ? 'on' : ''}`} />
          <span className="sim-device-name">{device ? device.name : 'Choose a simulator'}</span>
          <span className="sim-runtime">{device?.runtime ?? ''}</span>
          {/* Drawn, not typed: ⌄ (U+2304) sits high off the baseline and thins
              out at this size, which read as a stray mark rather than a menu. */}
          <svg
            className="sim-caret"
            viewBox="0 0 16 16"
            width="11"
            height="11"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.9"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
          >
            <path d="M4.5 6.5 8 10l3.5-3.5" />
          </svg>
        </button>
        {hardware('home', 'Home', '○')}
        {hardware('lock', 'Lock', '⏻')}
        {hardware('app-switcher', 'App switcher', '▤')}
        {/* What Simulator.app's Features and Device menus do: appearance, text
            size, location, Face ID, shake, screenshot, recording. A real menu,
            so it draws over the embedded screen. */}
        <button
          className="sim-btn"
          title="Device: appearance, location, Face ID, recording…"
          aria-label="Device menu"
          disabled={!udid || !tappable}
          onClick={(e) => {
            if (!udid) return
            const r = e.currentTarget.getBoundingClientRect()
            // A narrow pane hides its own buttons (.sim-hw); they head this
            // menu instead, and the pick comes back to be done here.
            const hw = e.currentTarget.parentElement?.querySelector<HTMLElement>('.sim-hw')
            const narrow = !!hw && hw.offsetParent === null
            void window.cove
              .simDeviceMenu(
                udid,
                device?.name ?? '',
                { x: r.left, y: r.bottom + 4 },
                narrow ? { landscape, foldable, folded } : undefined
              )
              .then((res) => {
                if (res.pick === 'home' || res.pick === 'lock' || res.pick === 'app-switcher')
                  void simInput({ type: 'press', button: res.pick })
                else if (res.pick === 'rotate') turn(landscape ? 'portrait' : 'left')
                else if (res.pick === 'fold') void toggleFold()
                else if (res.pick === 'open-app') void window.cove.simOpenApp?.(udid)
                if (res.ok) return
                setBusy(res.error ?? 'That did not work on this simulator.')
                setTimeout(() => setBusy(null), 6000)
              })
          }}
        >
          ⋯
        </button>
        {/* Turn the device. Which way is read off the frame the stream already
            reports, so the button is always the orientation you are not in. */}
        <button
          className="sim-btn sim-hw"
          title={landscape ? 'Rotate to portrait' : 'Rotate to landscape'}
          disabled={!udid || !tappable}
          onClick={() => turn(landscape ? 'portrait' : 'left')}
        >
          <svg
            className="sim-rotate-ic"
            viewBox="0 0 16 16"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.4"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
          >
            <rect x="2.4" y="4.6" width="11.2" height="7.4" rx="1.4" />
            <path d="M5.4 2.2a5.4 5.4 0 0 1 5.2 0" />
            <path d="M5.9 1.1 4.9 2.4l1.4.7" />
          </svg>
        </button>
        {/* A foldable (iPhone Duo): fold and unfold it from here. Apple's only
            control for this is a slider in Device Hub; this sends the same
            hinge event. The picture follows by itself. */}
        {foldable && (
          <button
            className="sim-btn sim-hw sim-fold"
            title={folded ? 'Unfold the device' : 'Fold the device'}
            aria-label={folded ? 'Unfold the device' : 'Fold the device'}
            disabled={!udid || folding}
            onClick={() => void toggleFold()}
          >
            <svg
              viewBox="0 0 16 16"
              width="14"
              height="14"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.4"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              {folded ? (
                <>
                  <rect x="5.2" y="2.4" width="5.6" height="11.2" rx="1.3" />
                  <path d="M2.2 8h1.6M12.2 8h1.6M3 6.8 1.8 8 3 9.2M13 6.8 14.2 8 13 9.2" />
                </>
              ) : (
                <>
                  <rect x="2" y="2.8" width="12" height="10.4" rx="1.4" />
                  <path d="M8 2.8v10.4" strokeDasharray="1.6 1.6" />
                </>
              )}
            </svg>
          </button>
        )}
        {typing && <span className="sim-typing">typing…</span>}
        {/* The escape hatch: Apple's own window, only when asked for. Until
            then it is kept out of sight, because a build opens it uninvited. */}
        <button
          className="sim-btn sim-hw sim-open-app"
          // No device chosen: it used to sit disabled and look broken. Pick one first.
          title={udid ? "Open this device in Apple's Simulator app" : 'Choose a simulator first'}
          onClick={() => (udid ? void window.cove.simOpenApp?.(udid) : setPicking(true))}
        >
          ↗
        </button>
        {onFloat && (
          <button
            className="sim-btn sim-float-out"
            data-testid="sim-to-float"
            title="Shrink to a floating preview"
            onClick={onFloat}
          >
            ⤡
          </button>
        )}
        {onClose && (
          <button className="sim-btn sim-close" title="Close the simulator" onClick={onClose}>
            ✕
          </button>
        )}
        {picking && (
          <>
            <div className="sim-scrim" onClick={() => setPicking(false)} />
            <div className="sim-menu">
              {devices.length === 0 && (
                <div className="sim-menu-empty">
                  No simulators found — install Xcode’s simulator runtimes.
                </div>
              )}
              {menuDevices.map((d) => (
                <div key={d.udid} className="sim-menu-row">
                  <button
                    className="sim-menu-item"
                    title={
                      d.state === 'Booted'
                        ? 'Mirror this simulator'
                        : `Boot ${d.name} and mirror it`
                    }
                    onClick={() => void choose(d)}
                  >
                    <span className={`sim-dot ${d.state === 'Booted' ? 'on' : ''}`} />
                    <span className="sim-menu-name">{d.name}</span>
                    <span className="sim-menu-rt">{d.runtime}</span>
                  </button>
                  {/* Shutting one down used to mean leaving for Simulator.app —
                      and a second booted device is what sends an app to a
                      screen nobody is watching. */}
                  {/* Sits over the runtime label rather than beside it: the
                      version keeps the right edge on every row, and hovering a
                      running device swaps it for the button in place, so
                      nothing shifts under the pointer. */}
                  {d.state === 'Booted' && (
                    <button
                      className={`sim-menu-off ${shuttingDown === d.udid ? 'working' : ''}`}
                      title={
                        shuttingDown === d.udid ? `Shutting down ${d.name}…` : `Shut down ${d.name}`
                      }
                      disabled={shuttingDown !== null}
                      onClick={(e) => {
                        e.stopPropagation()
                        void shutdown(d)
                      }}
                    >
                      {shuttingDown === d.udid ? <span className="sim-spinner" /> : '⏻'}
                    </button>
                  )}
                </div>
              ))}
            </div>
          </>
        )}
      </div>

      <div className={`sim-stage ${landscape ? 'sim-turned' : ''}`} ref={stageRef}>
        {frame && native && !snipStill ? (
          // The embedded screen is drawn by macOS over this box; the box itself
          // is clear and takes the pointer and the keys, as the picture did.
          <div
            ref={shotRef as React.RefObject<HTMLDivElement>}
            className={`sim-screen sim-native ${tappable ? 'live' : ''}`}
            style={{
              borderRadius: screenRadius,
              ...(landscape && turnedSize
                ? {
                    transform: `rotate(${orientation === 'left' ? 90 : -90}deg)`,
                    width: turnedSize.width,
                    height: turnedSize.height
                  }
                : fitSize
                  ? { width: fitSize.width, height: fitSize.height }
                  : {})
            }}
            role="img"
            aria-label={`${device?.name ?? 'iOS Simulator'} screen`}
            tabIndex={0}
            onPointerDown={onDown}
            onPointerMove={onMove}
            onPointerUp={onUp}
            onPointerCancel={onUp}
            onKeyDown={onKeyDown}
          />
        ) : frame && (frame.url || snipStill) ? (
          <img
            ref={shotRef as React.RefObject<HTMLImageElement>}
            className={`sim-screen ${tappable ? 'live' : ''}`}
            style={{
              borderRadius: screenRadius,
              // A rotated element keeps its original layout box, so the box has
              // to be given the picture's own proportions and the rotation put
              // on top of it. left is a quarter turn clockwise, right the other
              // way — the same convention iOS uses for the device itself.
              ...(landscape && turnedSize
                ? {
                    transform: `rotate(${orientation === 'left' ? 90 : -90}deg)`,
                    maxWidth: 'none',
                    maxHeight: 'none',
                    width: turnedSize.width,
                    height: turnedSize.height
                  }
                : {}),
              // Pinned to its measured size while snipping, so swapping in the
              // native-resolution still cannot resize the picture under the
              // selection layer.
              ...(snipping && snipBox ? { width: snipBox.width, height: snipBox.height } : {}),
              // Embedded, the still stands in at the size the screen was drawn.
              ...(native && !landscape && fitSize && !(snipping && snipBox)
                ? { width: fitSize.width, height: fitSize.height }
                : {})
            }}
            src={snipStill ?? frame.url}
            alt={`${device?.name ?? 'iOS Simulator'} screen`}
            draggable={false}
            tabIndex={0}
            onPointerDown={onDown}
            onPointerMove={onMove}
            onPointerUp={onUp}
            onPointerCancel={onUp}
            onKeyDown={snipping ? undefined : onKeyDown}
          />
        ) : (
          <div className="sim-empty">
            {busy ??
              (udid ? (
                // Gone: the banner below says so; nothing is on its way.
                gone ? null : (
                  'Waiting for the first frame…'
                )
              ) : (
                // The picker is the only thing to do from here, so say it once
                // and make the words themselves open it.
                <button className="sim-note-link" onClick={() => setPicking(true)}>
                  Pick a simulator to mirror it here
                </button>
              ))}
          </div>
        )}
        {snipping && snipBox && (
          // In-place snip: a crosshair layer sitting exactly over the frozen
          // picture, so you drag right on the phone — no separate popup.
          <div
            className="sim-snip"
            ref={snipLayerRef}
            style={{ ...snipBox, borderRadius: screenRadius }}
            onPointerDown={snipDown}
            onPointerMove={snipMove}
            onPointerUp={snipUp}
          >
            {snipRect ? (
              <div
                className="sim-snip-rect"
                style={{
                  left: snipRect.x,
                  top: snipRect.y,
                  width: snipRect.w,
                  height: snipRect.h
                }}
              />
            ) : (
              <div className="sim-snip-scrim" />
            )}
            {!snipRect && <div className="sim-snip-hint">Drag to snip · Esc to cancel</div>}
            <button
              className="sim-snip-cancel"
              onPointerDown={(e) => e.stopPropagation()}
              onClick={endSnip}
              title="Cancel (Esc)"
            >
              ✕ Cancel
            </button>
          </div>
        )}
        {busy && frame && !native && <div className="sim-status">{busy}</div>}
        {!native && !gone && streamWhy && (
          <div
            className="sim-streaming"
            role="status"
            title={`Could not embed the simulator's screen: ${streamWhy.why}`}
          >
            <span className="sim-streaming-dot" aria-hidden="true" />
            {!frame?.url
              ? 'Starting the device…'
              : streamWhy.retrying
                ? 'Streaming · embedding…'
                : `Streaming — ${streamWhy.why}`}
          </div>
        )}
        {/* The ripple marks a touch while the next streamed frame is on its way;
            the embedded screen answers at once and needs none. */}
        {ripple && !native && (
          <span
            key={ripple.id}
            className="sim-ripple"
            style={{ left: `${ripple.x}px`, top: `${ripple.y}px` }}
            onAnimationEnd={() => setRipple(null)}
          />
        )}
        {gone && frame && (
          <div className="sim-gone">
            <span>This simulator stopped responding.</span>
            <button
              className="sim-retry"
              onClick={() => {
                if (!udid) return
                setGone(false)
                void window.cove.simBoot(udid).then(async () => {
                  await refresh()
                  setReload((n) => n + 1)
                })
              }}
            >
              Boot it again
            </button>
          </div>
        )}
      </div>

      {/* Over the stage nothing HTML would show: the embedded screen is on top. */}
      {busy && frame && native && <div className="sim-note sim-busy-note">{busy}</div>}
      {/* The app ships its own baguette, so this only shows when that copy
          failed to start (a build made without it, or not an arm64 Mac). */}
      {!canInput && (
        <div className="sim-note">
          Tapping is off — the bundled input helper didn’t start. <code>brew install baguette</code>{' '}
          stands in; the mirror works without it.{' '}
          <button
            className="sim-note-link"
            onClick={() => {
              window.cove.clipboardWrite('brew install baguette')
              setCopied(true)
              setTimeout(() => setCopied(false), 1600)
            }}
          >
            {copied ? 'Copied' : 'Copy'}
          </button>
        </div>
      )}
      {/* Floating tool dock beside the phone (the stage is centred, so this sits
          in the margin, not over the screen). Room to grow more tools later. */}
      {udid && !mini && (
        <div className="pane-dock corner">
          <button
            className="pane-dock-btn"
            title="Snip a region of the screen into your message (⌘⇧S)"
            onClick={() =>
              window.dispatchEvent(
                new CustomEvent('cove:start-snip', { detail: { workspaceId, source: 'sim' } })
              )
            }
          >
            <span className="pane-dock-icon">✂</span>
            <span>Snip</span>
          </button>
        </div>
      )}
    </div>
  )
}
