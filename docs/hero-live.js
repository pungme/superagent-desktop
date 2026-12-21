/* The hero mockup, alive: the Conductor window and the iPhone drawn in HTML, playing a calm loop on the staged demo
   (landing-page, agents #101-#107). The static screenshots stay in the page for reduced motion and no-JS; this only
   takes over when motion is allowed. Everything is drawn at the real app's size (1440x900 window, 402x874 phone) and
   scaled to fit, so 1440 and 390 show the same picture. */
(() => {
  const mock = document.querySelector('.mock')
  if (!mock) return
  const reduce = matchMedia('(prefers-reduced-motion: reduce)')
  if (reduce.matches) return

  const css = `
.mock.live .mock-mac, .mock.live .mock-phone { display: none; }
.hl { --bg:#fff; --side:#ececf1; --ink:#1d1d1f; --ink2:#3a3a3c; --mut:#86868b; --line:#e5e5ea; --soft:#f4f4f6; --chip:#f0f0f2;
  --mine:#1c1c1e; --mineink:#fff; --amber:#c98a2c; --amberbg:#fbf3e8; --amberline:#efc68f; --blue:#3b7bf6; --bluebg:#f1f5fe; --blueline:#b4cbf6;
  --violet:#7c5cdb; --done:#9a9aa0; --tile:#fdebe4; --tileink:#e0703e; --win:#fff; --shadow:0 50px 100px -30px rgba(30,30,60,.45),0 18px 40px -20px rgba(30,30,60,.3); }
.mock[data-theme="dark"] .hl { --bg:#1e1e20; --side:#2a2a2e; --ink:#f2f2f7; --ink2:#d1d1d6; --mut:#8e8e93; --line:#38383c; --soft:#2a2a2d; --chip:#333337;
  --mine:#e9e9ee; --mineink:#111; --amberbg:#33291b; --amberline:#6b4f24; --bluebg:#1d2638; --blueline:#34518a; --tile:#3a2a24; --win:#1e1e20; }
.hl-mac { position: relative; z-index: 1; width: 100%; aspect-ratio: 1440 / 900; border-radius: 14px; box-shadow: var(--shadow); }
.hl-stage { position: absolute; left: 0; top: 0; width: 1440px; height: 900px; transform-origin: 0 0; border-radius: 16px; overflow: hidden;
  background: var(--side); color: var(--ink); font: 13px/1.5 -apple-system, BlinkMacSystemFont, "SF Pro Text", system-ui, sans-serif; -webkit-font-smoothing: antialiased; letter-spacing: 0; text-align: left; }
.hl-stage * { box-sizing: border-box; }
.hl-tl { position: absolute; left: 20px; top: 18px; display: flex; gap: 8px; } .hl-tl i { width: 12px; height: 12px; border-radius: 6px; }
.hl-side { position: absolute; left: 0; top: 0; bottom: 0; width: 247px; padding: 52px 10px 0 12px; font-size: 12.5px; color: var(--ink2); }
.hl-side .r { display: flex; align-items: center; gap: 9px; height: 28px; padding: 0 8px; border-radius: 7px; }
.hl-side .r b { font-weight: 600; color: var(--ink); }
.hl-side .h { font-size: 10.5px; letter-spacing: .07em; color: var(--mut); font-weight: 600; margin: 14px 8px 4px; display: flex; align-items: center; gap: 8px; }
.hl-side .chat { display: flex; gap: 9px; padding: 4px 8px; border-radius: 7px; line-height: 1.25; }
.hl-side .chat.sel { background: rgba(0,0,0,.06); } .mock[data-theme="dark"] .hl-side .chat.sel { background: rgba(255,255,255,.07); }
.hl-side .chat small { display: block; color: var(--mut); font-size: 11px; } .hl-side .chat em { margin-left: auto; font-style: normal; color: var(--mut); font-size: 10.5px; }
.hl-lp { width: 16px; height: 16px; border-radius: 5px; background: linear-gradient(135deg,#e05aa6,#a43ad6); color: #fff; font: 700 7.5px/16px -apple-system, system-ui; text-align: center; flex: none; }
.hl-fold { width: 16px; height: 16px; flex: none; color: var(--mut); background: currentColor; -webkit-mask: var(--fold) center / contain no-repeat; mask: var(--fold) center / contain no-repeat; }
.hl { --fold: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 16 16'%3E%3Cpath d='M1.8 4.2c0-.8.6-1.4 1.4-1.4h3l1.4 1.5h5.2c.8 0 1.4.6 1.4 1.4v6.2c0 .8-.6 1.4-1.4 1.4H3.2c-.8 0-1.4-.6-1.4-1.4z' fill='none' stroke='black' stroke-width='1.3'/%3E%3C/svg%3E"); }
.hl-badge { background: #f3c26b; color: #6b4300; font-size: 10px; font-weight: 600; border-radius: 9px; padding: 1px 7px; letter-spacing: 0; transition: opacity .4s, transform .4s; }
.hl-badge.off { opacity: 0; transform: scale(.8); }
.hl-cc { margin: 4px 0 0; padding: 10px 12px; border-radius: 12px; background: var(--win); box-shadow: 0 1px 2px rgba(0,0,0,.06), 0 0 0 1px var(--line); display: flex; gap: 10px; position: relative; }
.hl-cc::before { content: ""; position: absolute; left: 0; top: 12px; bottom: 12px; width: 3px; border-radius: 2px; background: #f3c26b; transition: opacity .4s; }
.hl-cc.calm::before { opacity: 0; }
.hl-cc .big { width: 34px; height: 34px; border-radius: 9px; background: linear-gradient(135deg,#e05aa6,#a43ad6); color: #fff; font: 700 14px/34px -apple-system, system-ui; text-align: center; flex: none; }
.hl-cc b { display: block; color: var(--ink); font-size: 13px; } .hl-cc .st { font-size: 11.5px; color: var(--mut); } .hl-cc .st em { font-style: normal; color: var(--amber); font-weight: 600; }
.hl-main { position: absolute; left: 247px; top: 0; right: 0; bottom: 0; background: var(--bg); border-radius: 10px 0 0 10px; box-shadow: -1px 0 0 var(--line); }
.hl-top { height: 52px; display: flex; align-items: center; gap: 8px; padding: 0 12px; border-bottom: 1px solid var(--line); font-size: 13px; }
.hl-top .ib { width: 30px; height: 28px; border-radius: 7px; background: var(--soft); display: grid; place-items: center; color: var(--mut); }
.hl-top .ib svg { width: 15px; height: 15px; }
.hl-top b { color: var(--ink); } .hl-top .p { color: var(--mut); font-size: 11.5px; } .hl-top .br { border: 1px solid var(--line); border-radius: 8px; padding: 1px 9px; font-size: 11px; color: var(--mut); }
.hl-chatcard { position: absolute; left: 23px; top: 77px; width: 478px; bottom: 30px; border-radius: 14px; background: var(--bg); box-shadow: 0 0 0 1px var(--line), 0 10px 30px -18px rgba(0,0,0,.25); display: flex; flex-direction: column; overflow: hidden; }
.hl-chathead { height: 40px; display: flex; align-items: center; gap: 8px; padding: 0 16px; border-bottom: 1px solid var(--line); background: var(--soft); font-size: 13.5px; }
.hl-chathead b { color: var(--ink); } .hl-chathead span { color: var(--mut); }
.hl-msgs { flex: 1; padding: 14px 16px 8px; display: flex; flex-direction: column; gap: 9px; overflow: hidden; }
.hl-b { max-width: 88%; padding: 10px 14px; border-radius: 14px; background: var(--soft); color: var(--ink); font-size: 13px; line-height: 1.6; }
.hl-b.me { align-self: flex-end; background: var(--mine); color: var(--mineink); max-width: 72%; }
.hl-b b { font-weight: 650; }
.hl-line { border: 1px solid var(--line); border-radius: 10px; padding: 9px 14px; color: var(--ink2); font-size: 12.5px; }
.hl-dots { display: inline-flex; gap: 4px; padding: 14px 16px; align-self: flex-start; border-radius: 14px; background: var(--soft); }
.hl-dots i { width: 6px; height: 6px; border-radius: 3px; background: var(--mut); animation: hl-dot 1s infinite ease-in-out; } .hl-dots i:nth-child(2) { animation-delay: .15s } .hl-dots i:nth-child(3) { animation-delay: .3s }
@keyframes hl-dot { 0%, 80%, 100% { opacity: .3; transform: translateY(0) } 40% { opacity: 1; transform: translateY(-2px) } }
.hl-comp { margin: 0 12px 12px; display: flex; gap: 8px; align-items: center; }
.hl-field { flex: 1; min-height: 38px; border-radius: 12px; background: var(--soft); padding: 9px 12px 9px 34px; position: relative; color: var(--ink); font-size: 13px; line-height: 1.5; }
.hl-field::before { content: "✳"; position: absolute; left: 12px; top: 8px; color: #d97757; }
.hl-field .ph { color: var(--mut); }
.hl-field .car { display: inline-block; width: 1.5px; height: 15px; background: var(--blue); vertical-align: -3px; margin-left: 1px; animation: hl-car 1s steps(1) infinite; }
@keyframes hl-car { 50% { opacity: 0 } }
.hl-send { width: 32px; height: 32px; border-radius: 16px; background: #b8b8bd; transition: background .25s; position: relative; flex: none; }
.hl-send.on { background: var(--ink); } .hl-send::after { content: "↑"; position: absolute; inset: 0; color: var(--bg); text-align: center; line-height: 32px; font-size: 15px; }
.hl-agents { position: absolute; left: 548px; right: 40px; top: 77px; bottom: 0; overflow: hidden; -webkit-mask: linear-gradient(#000 calc(100% - 70px), transparent); mask: linear-gradient(#000 calc(100% - 70px), transparent); }
.hl-ah { display: flex; align-items: center; gap: 8px; height: 26px; font-size: 11px; letter-spacing: .08em; color: var(--mut); font-weight: 600; }
.hl-ah .n { background: var(--chip); border-radius: 6px; padding: 0 6px; letter-spacing: 0; color: var(--ink2); }
.hl-ah .all { margin-left: auto; letter-spacing: 0; border-radius: 8px; background: var(--soft); padding: 2px 10px; font-weight: 500; color: var(--ink2); }
.hl-search { margin-top: 10px; height: 32px; border-radius: 8px; border: 1px solid var(--line); background: var(--soft); color: var(--mut); padding: 0 12px; line-height: 30px; font-size: 12.5px; }
.hl-tree { position: relative; margin-top: 18px; padding-left: 30px; }
.hl-tree::before { content: ""; position: absolute; left: 8px; top: -8px; bottom: 0; width: 1.5px; background: var(--line); }
.hl-tree::after { content: ""; position: absolute; left: 3px; top: -14px; width: 9px; height: 9px; border-radius: 6px; border: 1.5px solid var(--mut); background: var(--bg); }
/* The agents list, drawn like the app's (agent-cards.css, agent-ref.css): flat cards, every line on the tile's left edge.
   The wire (spine, branch, dot) stays: the app is getting it back (#567). */
.hl-sec { display: flex; align-items: baseline; gap: 6px; font-size: 10.5px; letter-spacing: .06em; font-weight: 600; color: var(--mut); text-transform: uppercase; margin: 12px 0 5px; line-height: 16px; }
.hl-sec:first-child { margin-top: 0; }
.hl-sec em { font-style: normal; font-weight: 500; letter-spacing: 0; opacity: .8; }
.hl-sec[data-s="needs"] { color: #d9822b; } .hl-sec[data-s="working"] { color: #5b8def; }
.hl-card { position: relative; margin-bottom: 8px; border-radius: 12px; border: 1px solid var(--line); background: var(--soft); padding: 9px 12px 9px 14px;
  box-shadow: 0 1px 2px rgba(0,0,0,.05), 0 6px 14px -8px rgba(0,0,0,.16); transition: background-color .5s, border-color .5s, box-shadow .5s; }
.hl-card.slim { margin-bottom: 5px; border-radius: 10px; padding-top: 6px; padding-bottom: 6px; box-shadow: none; }
.hl-card::before { content: ""; position: absolute; left: -26px; top: 14.5px; width: 9px; height: 9px; border-radius: 5px; background: var(--done); transition: background-color .5s, top .3s; }
.hl-card::after { content: ""; position: absolute; left: -20px; top: 18.25px; width: 20px; height: 1.5px; background: var(--line); transition: top .3s; }
.hl-card.slim::before { top: 11.5px; } .hl-card.slim::after { top: 15.25px; }
.hl-card[data-s="needs"] { background: var(--amberbg); border-color: var(--amberline); box-shadow: 0 0 0 3px rgba(240,180,100,.18); } .hl-card[data-s="needs"]::before { background: #e29a3a; }
.hl-card[data-s="working"] { background: color-mix(in srgb, #5b8def 6%, var(--bg)); border-color: color-mix(in srgb, #5b8def 48%, var(--line));
  box-shadow: 0 0 0 1px color-mix(in srgb, #5b8def 14%, transparent), 0 8px 20px -10px color-mix(in srgb, #5b8def 45%, transparent); }
.hl-card[data-s="working"]::before { background: #5b8def; }
.hl-card[data-s="ready"]::before { background: var(--violet); } .hl-card[data-s="waiting"]::before { background: #36a7b8; }
.hl-card[data-s="done"] { background: transparent; border-color: color-mix(in srgb, var(--line) 70%, transparent); }
.hl-card[data-s="done"] .hl-title { color: var(--ink2); font-weight: 500; } .hl-card[data-s="done"] .hl-tile { opacity: .7; }
.hl-row { display: flex; align-items: center; gap: 8px; height: 20px; }
.hl-tile { width: 20px; height: 20px; border-radius: 6px; background: var(--tile); color: var(--tileink); display: grid; place-items: center; flex: none; }
.hl-tile svg { width: 12px; height: 12px; }
.hl-ref { flex: none; display: inline-flex; align-items: center; height: 18px; padding: 0 6px; border-radius: 5px; font: 500 11px/18px ui-monospace, "SF Mono", Menlo, monospace;
  font-variant-numeric: tabular-nums; letter-spacing: -.1px; color: var(--ink2); background: rgba(127,127,127,.11); box-shadow: inset 0 0 0 .5px rgba(127,127,127,.18); }
.mock[data-theme="dark"] .hl-ref { background: rgba(255,255,255,.07); box-shadow: inset 0 0 0 .5px rgba(255,255,255,.1); }
.hl-row .hl-ref { margin-left: -2px; }
.hl-title { font-size: 13.5px; font-weight: 600; letter-spacing: -.05px; color: var(--ink); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.hl-card.slim .hl-title { font-size: 13px; font-weight: 500; }
.hl-right { margin-left: auto; flex: none; max-width: 50%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--mut); font-size: 11px; padding-left: 4px; }
.hl-sum { color: var(--ink2); opacity: .8; font-size: 12.5px; line-height: 18px; margin: 3px 0 0; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.hl-card.slim .hl-sum { display: none; }
.hl-why { margin: 2px 0 0; font-size: 12px; font-weight: 500; line-height: 16px; color: #13808c; }
.mock[data-theme="dark"] .hl-why { color: #5fd0dc; }
.hl-pp { margin-left: auto; flex: none; position: relative; isolation: isolate; width: 112px; height: 20px; border-radius: 10px; overflow: hidden; font-size: 11.5px; font-weight: 500;
  display: flex; align-items: center; justify-content: space-between; gap: 8px; padding: 1px 8px; font-variant-numeric: tabular-nums;
  background: color-mix(in srgb, #5b8def 10%, transparent); color: #4a7fe6; }
.mock[data-theme="dark"] .hl-pp { color: #7fa6f2; }
.hl-pp i { position: absolute; z-index: -1; left: 0; top: 0; bottom: 0; width: var(--p, 0%); background: color-mix(in srgb, currentColor 16%, transparent); }
.hl-pp span { position: relative; } .hl-pp [data-k="pct"] { font-weight: 600; }
.hl-pp.needs { background: rgba(232,150,46,.16); color: var(--amber); width: auto; gap: 6px; } .hl-pp.needs i { display: none; }
.hl-ask { margin: 10px 0 2px; border: 1px solid var(--amberline); border-radius: 10px; padding: 9px 12px 8px; background: rgba(255,255,255,.35); }
.mock[data-theme="dark"] .hl-ask { background: rgba(0,0,0,.15); }
.hl-ask .q { font-size: 13px; color: var(--ink); font-weight: 500; margin-bottom: 7px; }
.hl-opt { display: flex; gap: 40px; align-items: center; height: 34px; padding: 0 14px; border-radius: 8px; border: 1px solid var(--line); background: var(--bg); margin-bottom: 6px; font-size: 13px; color: var(--ink); transition: background-color .3s, border-color .3s, box-shadow .3s; }
.hl-opt small { color: var(--mut); font-size: 12px; } .hl-opt.pick { border-color: var(--blue); box-shadow: 0 0 0 3px rgba(59,123,246,.18); background: var(--bluebg); }
.hl-ask .nn { font-size: 12px; color: var(--mut); text-decoration: underline; }
.hl-sent { margin: 6px 0 0; font-size: 12px; color: #4a7fe6; }
.hl-fade { transition: opacity .6s ease; } .hl-gone { opacity: 0 !important; }
/* phone */
.hl-phone { position: absolute; z-index: 2; right: -3%; bottom: 0; width: 23%; max-width: 260px; aspect-ratio: 600 / 1227; filter: drop-shadow(0 30px 40px rgba(20,20,40,.35)); }
.hl-phone > img { position: absolute; inset: 0; width: 100%; height: 100%; pointer-events: none; }
.hl-screen { position: absolute; left: 5.333%; top: 2.5%; width: 89.333%; height: 94.98%; border-radius: 12.4% / 5.72%; overflow: hidden; background: var(--bg); }
.hl-pstage { position: absolute; left: 0; top: 0; width: 402px; height: 874px; transform-origin: 0 0; background: var(--bg); color: var(--ink); font: 15px/1.35 -apple-system, BlinkMacSystemFont, "SF Pro Text", system-ui, sans-serif; -webkit-font-smoothing: antialiased; text-align: left; }
.hl-pstage * { box-sizing: border-box; }
.hl-ps { height: 54px; display: flex; align-items: center; justify-content: space-between; padding: 8px 34px 0 46px; font-weight: 600; font-size: 17px; }
.hl-ps span:last-child { display: flex; gap: 6px; align-items: center; }
/* The phone, drawn like the iOS app's Conductor chat (Theme.swift colours, measured on a simulator capture of the
   app's harness with this same demo): grey header with the agents strip, the needs-you line, 18pt bubbles, the
   timestamp under the reply, receipts as bordered cards, the + / field / send composer. */
.hl-phone { --pbg: #fff; --ppanel: #f6f6f8; --pline: rgba(0,0,0,.08); --pline2: rgba(0,0,0,.13); --pbub: rgba(0,0,0,.045); --pt1: rgba(0,0,0,.85); --pt2: rgba(0,0,0,.5); --pt3: rgba(0,0,0,.36); --pbtn: rgba(0,0,0,.06); --pchip: rgba(0,0,0,.06); }
.mock[data-theme="dark"] .hl-phone { --pbg: #1e1f24; --ppanel: #26272e; --pline: rgba(255,255,255,.08); --pline2: rgba(255,255,255,.14); --pbub: rgba(255,255,255,.07); --pt1: rgba(255,255,255,.86); --pt2: rgba(255,255,255,.5); --pt3: rgba(255,255,255,.32); --pbtn: rgba(255,255,255,.1); --pchip: rgba(255,255,255,.08); }
.hl-phone .hl-screen, .hl-phone .hl-pstage { background: var(--pbg); color: var(--pt1); }
.hl-phone .hl-ps { background: var(--ppanel); }
.hl-pbar { position: relative; display: flex; align-items: center; height: 86px; padding: 0 0 0 8px; background: var(--ppanel); border-bottom: 1px solid var(--pline2); }
.hl-pic { flex: none; width: 36px; height: 36px; display: grid; place-items: center; color: var(--pt1); }
.hl-pic svg { width: 22px; height: 22px; }
.hl-pic.fold { color: var(--pt2); margin-right: 2px; }
.hl-chips { display: flex; gap: 7px; overflow: hidden; flex: 1; margin-right: 50px; -webkit-mask: linear-gradient(to left, transparent 0, #000 30px); mask: linear-gradient(to left, transparent 0, #000 30px); }
.hl-more { position: absolute; right: 12px; top: 50%; margin-top: -14px; width: 28px; height: 28px; border-radius: 14px; border: 2px solid var(--pt1); display: grid; place-items: center; }
.hl-more::before { content: "•••"; font-size: 9px; font-weight: 700; letter-spacing: 1px; margin-left: 1px; color: var(--pt1); }
.hl-chip { position: relative; flex: none; width: 162px; height: 66px; padding: 8px 10px 0 12px; border-radius: 12px; background: var(--pbg); box-shadow: inset 0 0 0 1px var(--pline); transition: background-color .5s, box-shadow .5s; overflow: hidden; }
.mock[data-theme="dark"] .hl-chip { background: rgba(255,255,255,.03); }
.hl-chip.amber { background: #f8f2e6; box-shadow: inset 0 0 0 1px rgba(224,149,46,.18); } .mock[data-theme="dark"] .hl-chip.amber { background: #3a3326; }
.hl-chip.amber::before { content: ""; position: absolute; left: 0; top: 0; bottom: 0; width: 3px; background: #e0a43a; }
.hl-chip .top { display: flex; align-items: center; gap: 6px; height: 20px; }
.hl-chip .dot { margin-left: auto; width: 7px; height: 7px; border-radius: 4px; }
.hl-chip.amber .dot { background: #e5922c; } .hl-chip.grey .dot { background: var(--pt3); }
.hl-chip.done .t { color: var(--pt2); }
.hl-chip .t { margin-top: 8px; font-size: 14.5px; line-height: 18px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; color: var(--pt1); }
.hl-ptile { flex: none; width: 20px; height: 20px; border-radius: 6px; display: grid; place-items: center; background: var(--pchip); color: var(--pt2); }
.hl-ptile svg { width: 11px; height: 11px; } .hl-ptile.bug { background: rgba(229,72,77,.14); color: #e5484d; }
.hl-pref { flex: none; font: 500 12px/17px ui-monospace, "SF Mono", Menlo, monospace; color: var(--pt2); background: var(--pchip); border-radius: 5px; padding: 0 5px; }
.hl-needs { color: #e0952e; padding: 0 16px 0 14px; height: 0; overflow: hidden; display: flex; align-items: center; gap: 9px; font-size: 15px; transition: height .45s ease; }
.hl-needs i { width: 8px; height: 8px; border-radius: 4px; background: #e5922c; flex: none; } .hl-needs b { font-weight: 400; flex: 1; }
.hl-needs svg { width: 9px; height: 14px; }
.hl-needs.on { height: 52px; }
.hl-pmsgs { position: absolute; left: 0; right: 0; top: 140px; bottom: 86px; padding: 14px 12px; display: flex; flex-direction: column; gap: 12px; overflow: hidden; transition: top .45s ease; }
.hl-needs.on + .hl-pmsgs { top: 192px; }
.hl-pmsgs > :first-child { margin-top: auto; }
.hl-stamp { align-self: center; color: var(--mut); font-size: 11.5px; }
.hl-pstamp { align-self: flex-start; color: var(--pt3); font-size: 12.5px; margin: -4px 0 0 0; }
.hl-pb { max-width: 84%; padding: 8px 14px; border-radius: 18px; background: var(--pbub); color: var(--pt1); font-size: 16px; line-height: 19px; align-self: flex-start; }
.hl-pb.me { align-self: flex-end; background: #18181b; color: #fff; } .mock[data-theme="dark"] .hl-pb.me { background: #ededee; color: #111; }
.hl-rc { align-self: flex-start; border: 1px solid var(--pline2); border-radius: 12px; padding: 9px 14px 9px 12px; font-size: 14.5px; max-width: 94%; }
.hl-rc .h { display: flex; align-items: center; gap: 7px; white-space: nowrap; }
.hl-rc .k { color: #26a86d; } .mock[data-theme="dark"] .hl-rc .k { color: #3ecf8e; }
.hl-rc b { font-weight: 600; overflow: hidden; text-overflow: ellipsis; }
.hl-rc .n { flex: none; font-size: 12.5px; color: var(--pt2); background: var(--pchip); border-radius: 9px; padding: 0 7px; line-height: 18px; }
.hl-rc small { display: block; color: var(--pt3); font-size: 13.5px; margin: 3px 0 0 19px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.hl-pq { display: flex; flex-direction: column; gap: 8px; }
.hl-pq .q { font-weight: 600; font-size: 15px; margin: 4px 2px 0; }
.hl-popt { position: relative; overflow: hidden; display: flex; justify-content: space-between; align-items: center; border: 1px solid var(--pline2); background: var(--pbg); border-radius: 12px; padding: 9px 14px; font-weight: 600; font-size: 15px; transition: background-color .3s, border-color .3s; }
.hl-popt small { display: block; color: var(--pt2); font-weight: 400; font-size: 12.5px; } .hl-popt::after { content: "→"; color: var(--mut); font-weight: 400; font-size: 18px; }
.hl-popt.pick { border-color: var(--pt2); background: var(--pbub); }
.hl-touch { position: absolute; width: 46px; height: 46px; border-radius: 23px; background: rgba(120,120,128,.35); left: 60%; top: 50%; margin: -23px 0 0 -23px; animation: hl-touch .7s ease-out forwards; pointer-events: none; }
@keyframes hl-touch { 0% { transform: scale(.4); opacity: 0 } 25% { opacity: 1 } 100% { transform: scale(1.6); opacity: 0 } }
.hl-psent { font-size: 13px; color: var(--pt2); margin: 0 2px; }
.hl-pcomp { position: absolute; left: 0; right: 0; bottom: 0; height: 86px; padding: 9px 12px 0; display: flex; gap: 8px; align-items: flex-start; background: var(--pbg); border-top: 1px solid var(--pline2); }
.hl-pbtn { flex: none; width: 34px; height: 34px; border-radius: 17px; background: var(--pbtn); display: grid; place-items: center; color: var(--pt2); }
.hl-pbtn svg { width: 15px; height: 15px; }
.hl-pfield { flex: 1; height: 34px; border-radius: 17px; border: 1px solid var(--pline2); background: var(--ppanel); display: flex; align-items: center; padding: 0 10px 0 3px; color: var(--pt3); gap: 6px; font-size: 16px; }
.hl-pfield .cl { flex: none; width: 27px; height: 27px; border-radius: 14px; border: 1.5px solid #ef5d5d; display: grid; place-items: center; color: #d97757; font-size: 19px; font-weight: 700; line-height: 1; }
.hl-pfield .mic { margin-left: auto; width: 13px; height: 17px; color: var(--pt2); }
.hl-in { animation: hl-in .45s cubic-bezier(.2,.8,.2,1) both; }
@keyframes hl-in { from { opacity: 0; transform: translateY(8px) scale(.985) } to { opacity: 1; transform: none } }
@media (max-width: 734px) { .hl-mac { border-radius: 8px; } .hl-phone { width: 30%; right: -2%; } }
`
  const st = document.createElement('style'); st.textContent = css; document.head.append(st)

  const h = (html) => { const t = document.createElement('template'); t.innerHTML = html.trim(); return t.content.firstElementChild }
  const SPARK = '<svg viewBox="0 0 12 12"><path d="M6 0.5 7.1 4.9 11.5 6 7.1 7.1 6 11.5 4.9 7.1 0.5 6 4.9 4.9Z" fill="none" stroke="currentColor" stroke-width="1.2" stroke-linejoin="round"/></svg>'
  const BUG = '<svg viewBox="0 0 12 12"><ellipse cx="6" cy="7" rx="3" ry="3.6" fill="none" stroke="currentColor" stroke-width="1.2"/><path d="M6 3.4v7.2M3 7H1.2M10.8 7H9M3.4 4.6 2 3.4M8.6 4.6 10 3.4M3.4 9.4 2 10.6M8.6 9.4 10 10.6" stroke="currentColor" stroke-width="1.1" stroke-linecap="round"/></svg>'

  /* ---------- the Mac window ---------- */
  const mac = h(`<div class="hl hl-mac" aria-hidden="true"><div class="hl-stage">
    <div class="hl-tl"><i style="background:#ff5f57"></i><i style="background:#febc2e"></i><i style="background:#28c840"></i></div>
    <div class="hl-side">
      <div class="r"><span style="color:var(--mut);font-size:13px">⊞</span><b>Default</b></div>
      <div class="r">☼&nbsp; Today</div><div class="r">◷&nbsp; Routines</div>
      <div class="h">RECENTS</div>
      <div class="chat"><span class="hl-lp">LP</span><span>Check the signup form<small>landing-page</small></span><em>now</em></div>
      <div class="chat"><span class="hl-lp">LP</span><span>Yearly pricing toggle<small>landing-page</small></span><em>now</em></div>
      <div class="chat sel"><span class="hl-lp">LP</span><span>Main<small>landing-page</small></span><em>now</em></div>
      <div class="chat"><span class="hl-fold"></span><span>Book a table for Friday<small>notes-app</small></span><em>1m</em></div>
      <div class="chat"><span class="hl-fold"></span><span>Weekend in Lisbon<small>notes-app</small></span><em>2m</em></div>
      <div class="chat"><span class="hl-fold"></span><span>Push notification copy<small>mobile-app</small></span><em>2m</em></div>
      <div class="h">CONDUCTOR <span class="hl-badge off" data-k="badge">1 needs you</span></div>
      <div class="hl-cc calm" data-k="cc"><span class="big">LP</span><span><b>landing-page</b><span class="st" data-k="ccst">3 waiting</span></span></div>
      <div class="h">CHATS</div><div class="r" style="color:var(--mut)">+ New chat, no project needed</div>
      <div class="h">PROJECTS</div><div class="h" style="margin-top:2px">⌄ WORK</div>
      <div class="r"><span class="hl-lp">LP</span>landing-page</div><div class="r"><span class="hl-fold"></span>mobile-app</div><div class="r"><span class="hl-fold"></span>design-system</div>
    </div>
    <div class="hl-main">
      <div class="hl-top"><span class="ib"><svg viewBox="0 0 16 16"><path d="M2 4.5c0-.8.6-1.4 1.4-1.4h3l1.4 1.5h4.8c.8 0 1.4.6 1.4 1.4v5.6c0 .8-.6 1.4-1.4 1.4H3.4c-.8 0-1.4-.6-1.4-1.4z" fill="none" stroke="currentColor" stroke-width="1.3"/></svg></span><span class="ib"><svg viewBox="0 0 16 16"><path d="M2.5 4.5l1 1 2-2M2.5 10.5l1 1 2-2M7.5 4.5h6M7.5 10.5h6" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"/></svg></span><span class="ib"><svg viewBox="0 0 16 16"><rect x="1.8" y="2.8" width="12.4" height="10.4" rx="2" fill="none" stroke="currentColor" stroke-width="1.3"/><path d="M4.5 6.5l2 1.6-2 1.6M8 10h3" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"/></svg></span><span class="ib"><svg viewBox="0 0 16 16"><circle cx="8" cy="8" r="6" fill="none" stroke="currentColor" stroke-width="1.3"/><path d="M2 8h12M8 2c2 2 2 10 0 12M8 2c-2 2-2 10 0 12" fill="none" stroke="currentColor" stroke-width="1.1"/></svg></span><span class="hl-lp" style="margin-left:4px">LP</span><b>landing-page</b><span class="p">~/Developer/landing-page</span><span class="br">⎇ main</span></div>
      <div class="hl-chatcard">
        <div class="hl-chathead"><span class="hl-lp">LP</span><b>landing-page</b><span>· Conductor ⌄</span></div>
        <div class="hl-msgs" data-k="msgs"></div>
        <div class="hl-comp"><div class="hl-field" data-k="field"><span class="ph">Message Claude…</span></div><span class="hl-send" data-k="send"></span></div>
      </div>
      <div class="hl-agents">
        <div class="hl-ah">AGENTS <span class="n" data-k="count">3</span><span class="all">All ⌄</span></div>
        <div class="hl-search">Search agents, #142 or WD-299</div>
        <div class="hl-tree" data-k="tree"></div>
      </div>
    </div>
  </div></div>`)

  /* ---------- the phone ---------- */
  const phone = h(`<div class="hl hl-phone" aria-hidden="true"><div class="hl-screen"><div class="hl-pstage">
    <div class="hl-ps"><span>9:41</span><span>
      <svg width="18" height="12" viewBox="0 0 18 12"><rect x="0" y="8" width="3" height="4" rx="1" fill="currentColor"/><rect x="5" y="5.5" width="3" height="6.5" rx="1" fill="currentColor"/><rect x="10" y="3" width="3" height="9" rx="1" fill="currentColor"/><rect x="15" y="0" width="3" height="12" rx="1" fill="currentColor"/></svg>
      <svg width="27" height="13" viewBox="0 0 27 13"><rect x=".5" y=".5" width="23" height="12" rx="3.5" fill="none" stroke="currentColor" opacity=".4"/><rect x="2" y="2" width="20" height="9" rx="2" fill="currentColor"/></svg></span></div>
    <div class="hl-pbar"><span class="hl-pic" style="width:30px"><svg viewBox="0 0 12 22" style="width:12px"><path d="M10 2 2 11l8 9" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg></span><span class="hl-pic fold"><svg viewBox="0 0 24 24"><path d="M2.5 6.5c0-1.1.9-2 2-2h4.6l2 2.2h8.4c1.1 0 2 .9 2 2v9.8c0 1.1-.9 2-2 2h-15c-1.1 0-2-.9-2-2z" fill="none" stroke="currentColor" stroke-width="1.4"/><path d="M2.5 9.5h19" stroke="currentColor" stroke-width="1.4"/></svg></span><div class="hl-chips" data-k="chips"></div><span class="hl-more"></span></div>
    <div class="hl-needs" data-k="needs"><i></i><b>Annual plan pricing needs you</b><svg viewBox="0 0 9 14"><path d="M2 2l5 5-5 5" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/></svg></div>
    <div class="hl-pmsgs" data-k="pmsgs"></div>
    <div class="hl-pcomp"><span class="hl-pbtn"><svg viewBox="0 0 16 16"><path d="M8 2v12M2 8h12" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg></span><div class="hl-pfield"><span class="cl">✳</span>Message Claude…<svg class="mic" viewBox="0 0 13 17"><rect x="3.5" y="1" width="6" height="10" rx="3" fill="none" stroke="currentColor" stroke-width="1.3"/><path d="M1 8a5.5 5.5 0 0 0 11 0M6.5 13.5V16" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"/></svg></div><span class="hl-pbtn"><svg viewBox="0 0 16 16"><path d="M8 14V2.5M3 7.5l5-5 5 5" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/></svg></span></div>
  </div></div><img src="shots/iphone-frame-600.webp" alt="" width="600" height="1227"></div>`)

  const k = (root, name) => root.querySelector(`[data-k="${name}"]`)
  const msgs = k(mac, 'msgs'), field = k(mac, 'field'), send = k(mac, 'send'), tree = k(mac, 'tree')
  const pmsgs = k(phone, 'pmsgs'), chips = k(phone, 'chips'), needsBar = k(phone, 'needs')

  /* ---------- fit to the page ---------- */
  const fit = () => {
    mac.firstElementChild.style.transform = `scale(${mac.clientWidth / 1440})`
    const s = phone.firstElementChild
    s.firstElementChild.style.transform = `scale(${s.clientWidth / 402})`
  }
  new ResizeObserver(fit).observe(mock)

  /* ---------- agents and their cards ---------- */
  const ORDER = ['needs', 'ready', 'working', 'waiting', 'done']
  const LABEL = { needs: 'Needs you', ready: 'Ready to check', working: 'Working', waiting: 'Waiting', done: 'Done' }
  const secs = {}
  for (const s of ORDER) secs[s] = h(`<div class="hl-sec" data-s="${s}"></div>`)
  const agents = {}
  const pill = (a) => {
    if (a.s === 'needs') return '<span class="hl-pp needs"><span>● Needs you</span></span>'
    if (a.s === 'working') return `<span class="hl-pp" style="--p:${a.p}%"><i></i><span>Working</span><span data-k="pct">${Math.round(a.p)}%</span></span>`
    if (a.s === 'ready') return `<span class="hl-right">${a.right || ''}</span>`
    return ''
  }
  const draw = (a) => {
    const el = a.el
    el.dataset.s = a.s
    el.classList.toggle('slim', a.s === 'ready' || a.s === 'done' || a.s === 'waiting')
    el.innerHTML = `<div class="hl-row"><span class="hl-tile">${a.bug ? BUG : SPARK}</span><span class="hl-ref">#${a.id}</span><span class="hl-title">${a.t}</span>${pill(a)}</div>
      ${a.s === 'waiting' ? `<div class="hl-why">${a.sum}</div>` : `<div class="hl-sum">${a.sum}</div>`}${a.ask || ''}${a.sent ? `<div class="hl-sent">Sent: ${a.sent}</div>` : ''}`
  }
  const add = (id, t, s, extra = {}) => {
    const a = (agents[id] = { id, t, s, p: 0, sum: '', ...extra })
    a.el = h('<div class="hl-card"></div>')
    a.fresh = true
    draw(a)
    return a
  }
  /* Lay the list out in state order; every card and label glides from where it was (FLIP on offsetTop, which the
     page's scale does not touch), new ones rise in. */
  const layout = () => {
    const before = new Map()
    for (const el of tree.children) before.set(el, { y: el.offsetTop, h: el.offsetHeight })
    const list = Object.values(agents)
    const frag = []
    for (const s of ORDER) {
      const inS = list.filter((a) => a.s === s).sort((x, y) => (s === 'done' ? y.at - x.at : x.id - y.id))
      if (!inS.length) continue
      secs[s].innerHTML = `${LABEL[s]} <em>${inS.length}</em>`
      frag.push(secs[s], ...inS.map((a) => a.el))
    }
    tree.replaceChildren(...frag)
    k(mac, 'count').textContent = list.length
    for (const el of frag) {
      const b = before.get(el)
      if (!b) { el.animate([{ opacity: 0, transform: 'translateY(10px)' }, { opacity: 1, transform: 'none' }], { duration: 520, easing: 'cubic-bezier(.2,.8,.2,1)' }); continue }
      const dy = b.y - el.offsetTop, nh = el.offsetHeight
      const kf = [{ transform: `translateY(${dy}px)` }, { transform: 'none' }]
      if (Math.abs(b.h - nh) > 1) { kf[0].height = b.h + 'px'; kf[1].height = nh + 'px'; el.style.overflow = 'hidden' }
      if (dy || kf[0].height) el.animate(kf, { duration: 700, easing: 'cubic-bezier(.25,.8,.25,1)' }).finished.then(() => { el.style.overflow = '' }, () => {})
    }
    // the sidebar card and badge follow the counts
    const n = (s) => list.filter((a) => a.s === s).length
    const needs = n('needs'), working = n('working'), waiting = n('waiting'), ready = n('ready')
    k(mac, 'badge').classList.toggle('off', !needs)
    k(mac, 'cc').classList.toggle('calm', !needs)
    const parts = []
    if (working) parts.push(`${working} working`)
    if (ready) parts.push(`${ready} ready`)
    if (waiting && !working) parts.push(`${waiting} waiting`)
    k(mac, 'ccst').innerHTML = needs ? `<em>Needs you</em> · ${parts.join(' · ')}` : parts.join(' · ') || 'All done'
  }
  const setState = (id, s, extra = {}) => { const a = agents[id]; Object.assign(a, { s, at: performance.now() }, extra); draw(a) }
  /* progress fills smoothly; the number counts with it */
  const tweens = {}
  const fill = (id, to, ms) => new Promise((done) => {
    const a = agents[id], from = a.p, t0 = performance.now()
    const tok = (tweens[id] = {})
    const step = (now) => {
      if (tweens[id] !== tok || stopped) return done()
      const x = Math.min(1, (now - t0) / ms), e = x < .5 ? 2 * x * x : 1 - Math.pow(-2 * x + 2, 2) / 2
      a.p = from + (to - from) * e
      const pp = a.el.querySelector('.hl-pp:not(.needs)')
      if (pp) { pp.style.setProperty('--p', a.p + '%'); const n = pp.querySelector('[data-k="pct"]'); if (n) n.textContent = Math.round(a.p) + '%' }
      if (x < 1) requestAnimationFrame(step); else done()
    }
    requestAnimationFrame(step)
  })

  /* ---------- the chat ---------- */
  const say = (box, el) => {
    el.classList.add('hl-in'); box.append(el)
    if (box.scrollHeight > box.clientHeight + 1) box.scrollTo({ top: box.scrollHeight, behavior: 'smooth' })
    return el
  }
  const bubble = (html, me) => h(`<div class="hl-b${me ? ' me' : ''}">${html}</div>`)
  const pbubble = (html, me) => h(`<div class="hl-pb${me ? ' me' : ''}">${html}</div>`)
  const ptile = (bug) => `<span class="hl-ptile${bug ? ' bug' : ''}">${bug ? BUG : SPARK}</span>`
  const receipt = (t, id, sub, bug) => h(`<div class="hl-rc"><div class="h"><span class="k">✦ New agent</span>${ptile(bug)}<b>${t}</b><span class="n">#${id}</span></div><small>${sub}</small></div>`)
  const chip = (id, t, cls = '', bug = false) => h(`<div class="hl-chip ${cls}" data-id="${id}"><div class="top">${ptile(bug)}<span class="hl-pref">#${id}</span><i class="dot"></i></div><div class="t">${t}</div></div>`)

  let stopped = false, visible = true, gen = 0
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
  const typeInto = async (text, my) => {
    field.innerHTML = '<span data-k="typed"></span><span class="car"></span>'
    const out = field.firstElementChild
    send.classList.add('on')
    for (let i = 1; i <= text.length; i++) {
      if (my !== gen) return
      out.textContent = text.slice(0, i)
      await sleep(text[i - 1] === ' ' ? 34 : 20 + Math.random() * 14)
    }
  }

  const reset = () => {
    for (const id of Object.keys(agents)) delete agents[id]
    for (const t of Object.keys(tweens)) delete tweens[t]
    msgs.replaceChildren(); pmsgs.replaceChildren(); tree.replaceChildren(); msgs.scrollTop = 0; pmsgs.scrollTop = 0
    field.innerHTML = '<span class="ph">Message Claude…</span>'; send.classList.remove('on')
    needsBar.classList.remove('on')
    chips.replaceChildren(chip(105, 'Darken the footer', 'grey'), chip(107, 'Dark mode tokens', 'done'), chip(106, 'Fix the flaky login test', 'done'))
    say(msgs, h('<div class="hl-b me">morning, anything new?</div>'))
    say(msgs, bubble('Two agents finished overnight: <b>#106</b> fixed the flaky login test and <b>#107</b> added the dark mode tokens. <b>#105</b> is waiting for a build slot.'))
    say(msgs, h('<div class="hl-stamp">Today 09:12</div>'))
    say(pmsgs, pbubble('morning, anything new?', true))
    say(pmsgs, pbubble('Two agents finished overnight. #105 is waiting for a build slot.'))
    say(pmsgs, h('<div class="hl-pstamp">Today 09:12</div>'))
    add(105, 'Darken the footer', 'waiting', { sum: 'Waiting for a build slot.' })
    add(106, 'Fix the flaky login test', 'done', { at: 1 })
    add(107, 'Dark mode tokens', 'done', { at: 2 })
    layout()
  }

  const ASK = `<div class="hl-ask"><div class="q">Should the annual plan show the monthly price?</div>
    <div class="hl-opt" data-o="yes">Yes <small>$8/mo, billed yearly</small></div><div class="hl-opt">No <small>$96 per year</small></div><div class="hl-opt">Other…</div><span class="nn">Not now</span></div>`

  const play = async () => {
    const my = ++gen
    const live = () => my === gen && !stopped
    reset()
    for (const el of [msgs, pmsgs, tree]) { el.classList.add('hl-fade'); el.classList.remove('hl-gone') }
    await sleep(700); if (!live()) return
    await typeInto('The hero wraps badly on phones, pricing needs a yearly switch, and can someone check the signup form still works?', my)
    if (!live()) return
    await sleep(380)
    const ask = 'The hero wraps badly on phones, pricing needs a yearly switch, and can someone check the signup form still works?'
    field.innerHTML = '<span class="ph">Message Claude…</span>'; send.classList.remove('on')
    say(msgs, bubble(ask, true))
    await sleep(260); say(pmsgs, pbubble(ask, true))
    await sleep(500); if (!live()) return
    const dots = say(msgs, h('<div class="hl-dots"><i></i><i></i><i></i></div>'))
    await sleep(1000); if (!live()) return
    dots.remove()
    say(msgs, bubble('Three jobs, three agents: <b>#101</b> tightens the hero copy, <b>#102</b> builds the yearly switch, <b>#103</b> goes through the signup form in the browser. I’ll tell you when something needs you.'))
    say(pmsgs, pbubble('Three jobs, three agents.'))
    await sleep(450)
    const spawn = [
      [101, 'Tighten the hero copy', 'Fix the hero wrap on phones', 'Rewriting the headline so it wraps in two lines.', false],
      [102, 'Yearly pricing toggle', 'Monthly and yearly prices on the cards', 'Building the switch: the cards read their price from one table.', false],
      [103, 'Check the signup form', 'Sign up with a test address in the browser', 'Opening the preview site and signing up with a test address.', true],
    ]
    for (const [id, t, sub, sum, bug] of spawn) {
      if (!live()) return
      add(id, t, 'working', { sum, bug, p: 2 }); layout()
      say(pmsgs, receipt(t, id, sub, bug))
      chips.prepend(chip(id, t, '', bug))
      await sleep(220)
    }
    const f101 = fill(101, 100, 4300)
    fill(103, 70, 7200)
    fill(102, 38, 9000)
    await sleep(1500); if (!live()) return
    add(104, 'Annual plan pricing', 'needs', { sum: 'Both ways are built and screenshotted.', ask: ASK }); layout()
    needsBar.classList.add('on')
    chips.prepend(chip(104, 'Annual plan pricing', 'amber'))
    const pq = say(pmsgs, h(`<div class="hl-pq"><div class="q">#104 asks: should the annual plan show the monthly price?</div>
      <div class="hl-popt" data-o="yes"><span>Yes<small>$8/mo, billed yearly</small></span></div><div class="hl-popt"><span>No<small>$96 per year</small></span></div></div>`))
    await f101; if (!live()) return
    setState(101, 'ready', { right: 'Have a look at the hero on your phone.' }); layout()
    const r101 = '<b>#101 is ready to check</b>: the headline is two lines down to 320 px, tested on three phones.'
    say(msgs, bubble(r101))
    await sleep(1600); if (!live()) return
    // the person answers #104 from the phone
    const yes = pq.querySelector('[data-o="yes"]')
    yes.append(h('<span class="hl-touch"></span>'))
    await sleep(160)
    yes.classList.add('pick')
    agents[104].el.querySelector('[data-o="yes"]')?.classList.add('pick')
    await sleep(750); if (!live()) return
    pq.replaceChildren(h('<div class="hl-psent">Sent to #104: Yes</div>'))
    needsBar.classList.remove('on')
    chips.querySelector('[data-id="104"]')?.classList.remove('amber')
    setState(104, 'working', { ask: '', sent: 'Yes', p: 8, sum: 'Showing the monthly price under the yearly one.' }); layout()
    fill(104, 52, 4200)
    await sleep(1500); if (!live()) return
    await fill(103, 100, 1100); if (!live()) return
    setState(103, 'ready', { right: 'The form works: signed up with a test address.' }); layout()
    say(msgs, bubble('<b>#103</b> signed up with a test address: the form works.'))
    say(pmsgs, pbubble('#101 and #103 are ready to check.'))
    await sleep(1900); if (!live()) return
    setState(101, 'done'); layout()
    say(msgs, h('<div class="hl-line">Closed #101 Tighten the hero copy (done). A follow-up reopens it.</div>'))
    await sleep(3400); if (!live()) return
    for (const el of [msgs, pmsgs, tree]) el.classList.add('hl-gone')
    await sleep(700)
  }

  const loop = async () => {
    while (!stopped) {
      if (!visible || document.hidden) { await sleep(400); continue }
      await play()
    }
  }

  /* ---------- start ---------- */
  mock.prepend(mac); mock.insertBefore(phone, mac.nextSibling)
  const glow = mock.querySelector('.mock-glow'); if (glow) mock.prepend(glow)
  mock.classList.add('live')
  mac.removeAttribute('aria-hidden'); mac.setAttribute('role', 'img')
  mac.setAttribute('aria-label', mock.querySelector('.mock-mac')?.alt || 'Superagent running a team of agents')
  fit()
  new IntersectionObserver((es) => { visible = es[0].isIntersecting }, { threshold: 0.15 }).observe(mock)
  reduce.addEventListener('change', () => {
    if (!reduce.matches) return
    stopped = true; gen++
    mac.remove(); phone.remove(); mock.classList.remove('live'); window.__heroStatic && window.__heroStatic()
  })
  window.__heroLive = { play, reset, get gen() { return gen } }
  loop()
})()
