/* The hero, alive: everyday jobs being finished in the Superagent window, with the same chat on the iPhone.
   Main first delegates three everyday jobs to agents and shows their states.
   1. Fourteen receipts become one expense report (PDF), and the email that sends it is allowed from the phone.
   2. A dinner plan with a shopping list is made, opens beside the chat, and is changed by asking from the phone.
   Drawn in HTML at the app's own size (1440x900 window, 402x874 phone) and scaled to fit. Phone widths get the app's
   stacked layout (result above, chat below; 560x860, sidebar folded) and no iPhone, so the words stay readable.
   Reduced motion holds the Conductor still; the pictures (shots/hero-*) stay for no-JS. All names and numbers are made up. */
(() => {
  const mock = document.querySelector('.mock'), win = mock && mock.querySelector('.mock-win')
  if (!win) return
  const reduce = matchMedia('(prefers-reduced-motion: reduce)')
  const narrow = matchMedia('(max-width: 734px)')

  const css = `
.mock.live .mock-mac, .mock.live .mock-phone { display: none; }
.hl { --bg:#fff; --side:#ececf1; --ink:#1d1d1f; --ink2:#3a3a3c; --mut:#86868b; --line:#e5e5ea; --soft:#f4f4f6; --mine:#18181b; --mineink:#fff;
  --amberbg:#fbf3e8; --amberline:#efc68f; --amber:#e29a3a; --card:#fff; --shadow:0 50px 100px -30px rgba(30,30,60,.45),0 18px 40px -20px rgba(30,30,60,.3); }
.mock[data-theme="dark"] .hl { --bg:#1e1e20; --side:#2a2a2e; --ink:#f2f2f7; --ink2:#d1d1d6; --mut:#8e8e93; --line:#38383c; --soft:#2a2a2d; --mine:#e9e9ee; --mineink:#111;
  --amberbg:#33291b; --amberline:#6b4f24; --card:#29292c; }
.hl * { box-sizing: border-box; }
.hl svg { display: block; fill: none; stroke: currentColor; stroke-width: 1.4; stroke-linecap: round; stroke-linejoin: round; }
.hl-mac { position: absolute; inset: 0; border-radius: 14px; box-shadow: var(--shadow); }
.hl-stage, .hl-pstage { position: absolute; left: 0; top: 0; transform-origin: 0 0; font-family: -apple-system, BlinkMacSystemFont, "SF Pro Text", system-ui, sans-serif; -webkit-font-smoothing: antialiased; letter-spacing: 0; text-align: left; color: var(--ink); }
.hl-stage { width: 1440px; height: 900px; border-radius: 16px; overflow: hidden; background: var(--side); font-size: 14px; line-height: 1.5; }
.hl-tl { position: absolute; z-index: 2; left: 20px; top: 20px; display: flex; gap: 8px; } .hl-tl i { width: 12px; height: 12px; border-radius: 6px; }

/* sidebar */
.hl-side { position: absolute; left: 0; top: 0; bottom: 0; width: 247px; padding: 54px 10px 0; color: var(--ink2); }
.hl-ws { display: flex; align-items: center; gap: 10px; padding: 6px 10px 6px 8px; margin-bottom: 8px; }
.hl-ws .av { width: 30px; height: 30px; border-radius: 15px; background: #18181b; display: grid; place-items: center; flex: none; }
.hl-ws .av::after { content: ""; width: 11px; height: 11px; border-radius: 3.5px; background: #fff; }
.hl-ws b { display: block; font-size: 14px; line-height: 17px; font-weight: 650; color: var(--ink); } .hl-ws small { display: block; font-size: 11.5px; line-height: 14px; color: var(--mut); }
.hl-ws svg { width: 12px; height: 12px; margin-left: auto; color: var(--mut); }
.hl-side .r { display: flex; align-items: center; gap: 12px; height: 32px; padding: 0 10px; } .hl-side .r svg { width: 16px; height: 16px; color: var(--mut); }
.hl-side .h { font-size: 11px; letter-spacing: .07em; color: var(--mut); font-weight: 600; margin: 14px 10px 5px; }
.hl-side .c { display: flex; gap: 11px; padding: 6px 10px; border-radius: 8px; line-height: 17px; font-size: 13.5px; transition: background-color .4s; }
.hl-side .c svg { width: 17px; height: 17px; margin-top: 1px; color: var(--mut); flex: none; }
.hl-side .c small { display: block; color: var(--mut); font-size: 11.5px; line-height: 15px; } .hl-side .c em { margin-left: auto; font-style: normal; color: var(--mut); font-size: 11px; }
.hl-side .c.sel { background: rgba(0,0,0,.06); } .mock[data-theme="dark"] .hl-side .c.sel { background: rgba(255,255,255,.08); }

/* the desk: toolbar, result, chat */
.hl-main { position: absolute; left: 247px; top: 8px; right: 8px; bottom: 8px; background: var(--bg); border-radius: 12px; overflow: hidden; box-shadow: 0 0 0 1px var(--line); }
.hl-top { height: 48px; display: flex; align-items: center; gap: 8px; padding: 0 14px; border-bottom: 1px solid var(--line); white-space: nowrap; }
.hl-top .ib { width: 30px; height: 28px; border-radius: 7px; background: var(--soft); display: grid; place-items: center; color: var(--mut); } .hl-top .ib svg { width: 15px; height: 15px; }
.hl-top .ib.on { color: var(--ink); background: var(--line); }
.hl-top .fo { width: 17px; height: 17px; margin-left: 8px; color: var(--ink2); } .hl-top .fo svg { width: 17px; height: 17px; }
.hl-top span.p { color: var(--mut); } .hl-top b { font-weight: 650; }
.hl-desk { position: absolute; left: 0; right: 0; top: 48px; bottom: 0; overflow: hidden; }
.hl-pane { position: absolute; left: 0; top: 0; bottom: 0; width: 765px; overflow: hidden; border-right: 1px solid var(--line); background: var(--bg); transform: translateX(-100%); transition: transform .75s cubic-bezier(.22,.8,.24,1); }
.hl-chat { position: absolute; right: 0; top: 0; bottom: 0; left: 0; display: flex; flex-direction: column; background: var(--bg); transition: left .75s cubic-bezier(.22,.8,.24,1), top .75s cubic-bezier(.22,.8,.24,1); }
.hl-desk.open .hl-pane { transform: none; } .hl-desk.open .hl-chat { left: 765px; }
.hl-desk.snap .hl-pane, .hl-desk.snap .hl-chat, .hl-desk.conductor .hl-pane, .hl-desk.conductor .hl-chat { transition: none; }
.hl-fade { transition: opacity .35s ease; } .hl-gone { opacity: 0 !important; }

/* chat */
.hl-msgs { flex: 1; min-height: 0; padding: 18px 18px 10px; display: flex; flex-direction: column; gap: 10px; overflow: hidden; }
.hl-b { align-self: flex-start; max-width: 92%; padding: 11px 15px; border-radius: 15px 15px 15px 5px; background: var(--soft); font-size: 14.5px; line-height: 1.5; }
.hl-b.me { align-self: flex-end; max-width: 370px; background: var(--mine); color: var(--mineink); border-radius: 15px 15px 5px 15px; }
.hl b { font-weight: 650; }
.hl-steps { font-size: 13px; color: var(--mut); padding-left: 2px; display: flex; align-items: center; gap: 8px; } .hl-steps b { color: var(--ink2); font-weight: 550; }
.hl-spin { flex: none; width: 13px; height: 13px; border-radius: 7px; border: 1.8px solid var(--line); border-top-color: var(--mut); animation: hl-spin .8s linear infinite; } @keyframes hl-spin { to { transform: rotate(1turn); } }
.hl-thumbs { display: flex; gap: 6px; align-items: center; } .hl-msgs > .hl-thumbs, .hl-pmsgs > .hl-thumbs { align-self: flex-end; }
.hl-rcp { position: relative; flex: none; width: 38px; height: 48px; padding: 7px 6px; border-radius: 7px; background: #fff; box-shadow: inset 0 0 0 1px rgba(0,0,0,.14); display: flex; flex-direction: column; gap: 4px; }
.hl-rcp i { height: 2px; border-radius: 1px; background: #c3c3c8; } .hl-rcp i:first-child { width: 60%; height: 3px; background: #55555a; align-self: center; } .hl-rcp i:last-child { margin-top: auto; width: 55%; height: 3px; background: #1d1d1f; align-self: flex-end; }
.hl-more { flex: none; width: 38px; height: 48px; border-radius: 7px; background: var(--line); color: var(--ink2); display: grid; place-items: center; font-size: 13px; font-weight: 600; }
.hl-ok { border: 1px solid var(--amberline); background: var(--amberbg); border-radius: 12px; padding: 12px 14px; font-size: 14px; line-height: 1.4; }
.hl-ok p { display: flex; gap: 9px; align-items: center; } .hl-ok p::before { content: ""; width: 8px; height: 8px; border-radius: 4px; background: var(--amber); flex: none; }
.hl-ok div { display: flex; gap: 8px; justify-content: flex-end; margin-top: 10px; }
.hl-btn { position: relative; border-radius: 16px; height: 32px; line-height: 30px; padding: 0 16px; font-weight: 600; font-size: 13.5px; border: 1px solid var(--line); background: var(--bg); transition: transform .2s, opacity .3s; } .hl-btn.yes { background: var(--mine); border-color: var(--mine); color: var(--mineink); }
.hl-btn.pick { transform: scale(.95); opacity: .75; }
.hl-comp { flex: none; padding: 12px 14px 14px; border-top: 1px solid var(--line); display: flex; gap: 10px; align-items: flex-end; }
.hl-field { flex: 1; min-width: 0; min-height: 42px; border-radius: 13px; background: var(--soft); padding: 10px 14px; font-size: 14.5px; line-height: 22px; }
.hl-field .hl-thumbs { margin-bottom: 9px; } .hl-field .tx { display: flex; gap: 10px; } .hl-claude { flex: none; width: 16px; height: 16px; margin-top: 3px; } .hl .hl-claude { stroke: none; }
.hl-ph { color: var(--mut); }
.hl-car { display: inline-block; width: 1.5px; height: 17px; background: var(--ink); vertical-align: -3px; margin-left: 1px; animation: hl-car 1s steps(1) infinite; } @keyframes hl-car { 50% { opacity: 0 } }
.hl-send { flex: none; width: 36px; height: 36px; margin-bottom: 3px; border-radius: 18px; background: #b3b3b8; color: #fff; display: grid; place-items: center; transition: background-color .25s; } .hl-send svg { width: 16px; height: 16px; stroke-width: 1.8; }
.mock[data-theme="dark"] .hl-send { background: #55555a; } .hl .hl-send.on { background: var(--mine); color: var(--mineink); }

/* the result's own frame */
.hl-tabs { height: 40px; display: flex; align-items: flex-end; padding: 0 10px; background: var(--soft); }
.hl-tabs span { display: flex; align-items: center; gap: 9px; height: 33px; padding: 0 16px 0 12px; border-radius: 9px 9px 0 0; background: var(--bg); font-size: 13px; font-weight: 550; } .hl-tabs svg { width: 14px; height: 14px; color: var(--mut); }

/* the PDF */
.hl-pdfbar { height: 44px; background: #3b3b3d; color: #f1f1f3; display: flex; align-items: center; justify-content: space-between; padding: 0 20px; font-size: 13.5px; } .hl-pdfbar span { display: flex; gap: 18px; align-items: center; } .hl-pdfbar svg { width: 16px; height: 16px; } .hl-pdfbar em { font-style: normal; background: #1d1d1f; padding: 2px 9px; }
.hl-pdf { position: absolute; left: 0; right: 0; top: 84px; bottom: 0; background: #29292b; overflow: hidden; }
.hl-page { position: absolute; left: 50%; top: 18px; width: 672px; height: 952px; margin-left: -336px; background: #fff; color: #1d1d1f; padding: 36px 48px; box-shadow: 0 10px 30px rgba(0,0,0,.35); transition: transform 1.8s cubic-bezier(.5,0,.2,1); }
.hl-page .hd { display: flex; justify-content: space-between; font-size: 12.5px; color: #6e6e73; }
.hl-page h3 { font: 700 40px/1.1 "New York", ui-serif, Georgia, serif; letter-spacing: -.01em; margin: 8px 0 0; color: #1d1d1f; }
.hl-page .sum { display: flex; margin: 20px 0 0; background: #1d1d1f; color: #fff; border-radius: 14px; padding: 17px 24px; align-items: flex-end; gap: 34px; }
.hl-page .sum small { display: block; font-size: 12px; color: #a1a1a6; line-height: 16px; } .hl-page .sum b { display: block; font-size: 19px; line-height: 24px; margin-top: 3px; } .hl-page .sum div:first-child { margin-right: auto; } .hl-page .sum div:first-child b { font-size: 40px; line-height: 42px; letter-spacing: -.02em; }
.hl-page .bar { display: flex; gap: 3px; height: 12px; margin: 22px 0 10px; } .hl-page .bar i { border-radius: 3px; transform-origin: 0 50%; }
.hl-page .lg { display: flex; justify-content: space-between; font-size: 12.5px; color: #6e6e73; } .hl-page .lg b { display: block; color: #1d1d1f; font-size: 14.5px; } .hl-page .lg i { display: inline-block; width: 9px; height: 9px; border-radius: 3px; margin-right: 6px; }
.hl-page .t { margin-top: 18px; border-top: 1.5px solid #1d1d1f; } .hl-page .t div { display: grid; grid-template-columns: 66px 180px 1fr auto; height: 26px; align-items: center; border-bottom: 1px solid #ececef; font-size: 13px; } .hl-page .t span { color: #6e6e73; } .hl-page .t em { font-style: normal; font-variant-numeric: tabular-nums; } .hl-page .t .tot { border: 0; font-weight: 700; font-size: 15px; height: 40px; }

/* the dinner app */
.hl-app { position: absolute; left: 0; top: 40px; width: 764px; bottom: 0; padding: 32px 34px; background: var(--bg); display: grid; grid-template-columns: 1fr 272px; grid-template-rows: auto 1fr; gap: 22px 30px; transform-origin: 0 0; }
.hl-app h3 { grid-column: span 2; display: flex; align-items: baseline; gap: 14px; margin: 0; font: 700 42px/1.1 -apple-system, BlinkMacSystemFont, "SF Pro Display", system-ui, sans-serif; letter-spacing: -.025em; color: var(--ink); } .hl-app h3 small { font: 400 16px/1.2 -apple-system, system-ui, sans-serif; letter-spacing: 0; color: var(--mut); }
.hl-ton { position: relative; height: 238px; border-radius: 22px; background: #1a1a1c; color: #fff; overflow: hidden; padding: 24px 26px; display: flex; flex-direction: column; } .mock[data-theme="dark"] .hl-ton { background: #0e0e0f; }
.hl-ton small { font-size: 14px; color: #a1a1a6; } .hl-ton b { font-size: 31px; line-height: 34px; letter-spacing: -.02em; margin-top: auto; width: 150px; } .hl-ton em { font-style: normal; font-size: 14px; color: #a1a1a6; margin-top: 8px; }
.hl-ton svg { position: absolute; right: -50px; top: -14px; width: 268px; height: 268px; }
.hl-days { margin-top: 12px; } .hl-days div { position: relative; display: grid; grid-template-columns: 56px 1fr auto; align-items: center; height: 57px; padding: 0 6px; border-bottom: 1px solid var(--line); font-size: 17px; font-weight: 600; } .hl-days div:last-child { border: 0; }
.hl-days span, .hl-days em { font-style: normal; font-weight: 400; font-size: 14px; color: var(--mut); }
.hl-days .new::before { content: ""; position: absolute; inset: 4px -8px; border-radius: 12px; background: var(--ink); opacity: 0; animation: hl-new 2.4s ease-out; } @keyframes hl-new { 0% { opacity: 0 } 12% { opacity: .12 } 60% { opacity: .1 } 100% { opacity: 0 } }
.hl-shop { background: var(--soft); border-radius: 22px; padding: 22px 22px 10px; align-self: start; } .hl-shop h4 { display: flex; justify-content: space-between; align-items: baseline; margin: 0 0 8px; font-size: 18px; font-weight: 650; color: var(--ink); } .hl-shop h4 small { font-size: 13.5px; font-weight: 400; color: var(--mut); font-variant-numeric: tabular-nums; }
.hl-it { position: relative; display: flex; align-items: center; gap: 12px; height: 42px; font-size: 15.5px; transition: color .3s; } .hl-it i { flex: none; width: 21px; height: 21px; border-radius: 11px; border: 1.6px solid #b5b5ba; display: grid; place-items: center; color: transparent; transition: background-color .25s, border-color .25s; } .hl-it i svg { width: 11px; height: 11px; stroke-width: 2.4; }
.hl-it.on { color: var(--mut); text-decoration: line-through; } .hl-it.on i { background: var(--ink); border-color: var(--ink); color: var(--bg); }

/* the iPhone: over the window's sidebar, clear of the result and the chat */
.hl-phone { position: absolute; z-index: 2; left: -6%; bottom: 0; width: 23%; max-width: 260px; aspect-ratio: 600 / 1227; filter: drop-shadow(0 30px 40px rgba(20,20,40,.35)); }
.hl-phone > img { position: absolute; inset: 0; width: 100%; height: 100%; pointer-events: none; }
.hl-screen { position: absolute; left: 5.333%; top: 2.5%; width: 89.333%; height: 94.98%; border-radius: 12.4% / 5.72%; overflow: hidden; background: var(--bg); }
.hl-pstage { width: 402px; height: 874px; background: var(--bg); font-size: 17px; line-height: 1.35; }
.hl-ps { height: 54px; display: flex; align-items: center; justify-content: space-between; padding: 8px 34px 0 46px; font-weight: 600; } .hl-ps span:last-child { display: flex; gap: 6px; }
.hl-pbar { position: relative; height: 60px; text-align: center; padding-top: 8px; } .hl-pbar b { display: block; font-size: 17px; line-height: 21px; } .hl-pbar small { font-size: 13px; color: var(--mut); }
.hl-pbar i { position: absolute; top: 8px; width: 42px; height: 42px; border-radius: 21px; box-shadow: 0 0 0 1px var(--line); display: grid; place-items: center; } .hl-pbar i svg { width: 18px; height: 18px; stroke-width: 1.8; } .hl-pbar i:first-child { left: 14px; } .hl-pbar i:last-child { right: 14px; }
.hl-pmsgs { position: absolute; left: 0; right: 0; top: 114px; bottom: 84px; padding: 12px 14px; display: flex; flex-direction: column; gap: 11px; overflow: hidden; } .hl-pmsgs > :first-child { margin-top: auto; }
.hl-pb { align-self: flex-start; max-width: 86%; padding: 10px 16px; border-radius: 20px; background: var(--soft); font-size: 18px; line-height: 23px; } .hl-pb.me { align-self: flex-end; background: var(--mine); color: var(--mineink); }
.hl-phone .hl-steps { font-size: 15px; } .hl-phone .hl-rcp, .hl-phone .hl-more { width: 46px; height: 58px; } .hl-phone .hl-more { font-size: 16px; }
.hl-phone .hl-ok { border-radius: 18px; padding: 15px 14px 14px; font-size: 17px; line-height: 22px; font-weight: 600; } .hl-phone .hl-ok p { align-items: flex-start; } .hl-phone .hl-ok p::before { margin-top: 7px; } .hl-phone .hl-ok div { margin-top: 13px; } .hl-phone .hl-btn { flex: 1; height: 44px; line-height: 42px; border-radius: 22px; font-size: 17px; text-align: center; }
.hl-pcomp { position: absolute; left: 0; right: 0; bottom: 0; height: 84px; padding: 10px 14px 0; display: flex; gap: 9px; background: var(--bg); border-top: 1px solid var(--line); }
.hl-pcomp i { flex: none; width: 38px; height: 38px; border-radius: 19px; background: var(--soft); display: grid; place-items: center; color: var(--mut); } .hl-pcomp i svg { width: 16px; height: 16px; stroke-width: 1.8; } .hl-pcomp i.on { background: var(--mine); color: var(--mineink); }
.hl-pfield { flex: 1; min-width: 0; height: 38px; border-radius: 19px; box-shadow: 0 0 0 1px var(--line); display: flex; align-items: center; padding: 0 14px; font-size: 16.5px; white-space: nowrap; overflow: hidden; justify-content: flex-start; } .hl-pfield.long { justify-content: flex-end; }
.hl-plist { position: absolute; inset: 54px 0 0; background: var(--bg); padding: 14px 20px; } .hl-plist h5 { font-size: 32px; line-height: 38px; font-weight: 700; letter-spacing: -.02em; margin: 0 0 12px; color: var(--ink); } .hl-plist div { display: flex; gap: 14px; padding: 14px 0; border-bottom: 1px solid var(--line); } .hl-plist svg { width: 24px; height: 24px; flex: none; color: var(--mut); margin-top: 2px; } .hl-plist b, .hl-plist small { display: block; } .hl-plist b { font-size: 18px; } .hl-plist small { font-size: 15px; color: var(--mut); }
.hl-touch { position: absolute; width: 46px; height: 46px; border-radius: 23px; background: rgba(140,140,148,.45); left: 50%; top: 50%; margin: -23px 0 0 -23px; animation: hl-touch .7s ease-out forwards; pointer-events: none; } @keyframes hl-touch { 0% { transform: scale(.4); opacity: 0 } 25% { opacity: 1 } 100% { transform: scale(1.6); opacity: 0 } }
.hl-in { animation: hl-in .45s cubic-bezier(.2,.8,.2,1) both; } @keyframes hl-in { from { opacity: 0; transform: translateY(8px) } to { opacity: 1; transform: none } }


/* Conductor: Main on the left, its real-shaped cards on the right. No browser is open. */
.conductor .hl-chat { left: 0 !important; right: 580px; }
.conductor .hl-chat::before { content: 'Main'; padding: 18px 22px; border-bottom: 1px solid var(--line); font-size: 19px; font-weight: 650; }
.conductor .hl-pane { left: auto; right: 0; width: 580px; border-right: 0; border-left: 1px solid var(--line); }
.conductor .hl-msgs { gap: 14px; padding: 22px; }
.conductor .hl-b { font-size: 17px; padding: 13px 16px; }
.conductor .hl-b.me { max-width: 94%; }
.hl-conductor { padding: 20px 24px; height: 100%; background: var(--bg); }
.hl-conductor h3 { display: flex; align-items: center; gap: 10px; font-size: 23px; letter-spacing: -.02em; margin: 0; }
.hl-conductor h3 span { background: var(--soft); padding: 1px 8px; border-radius: 6px; font-size: 14px; color: var(--mut); }
.hl-conductor > p { color: var(--mut); margin: 5px 0 20px; font-size: 14px; }
.hl-agent-list { border-left: 1px solid var(--line); padding-left: 20px; margin-left: 4px; }
.hl-agent-card { position: relative; border: 1px solid var(--line); border-radius: 12px; background: var(--soft); padding: 15px; margin: 0 0 16px; }
.hl-agent-card::before { content: ''; position: absolute; width: 20px; height: 1px; background: var(--line); left: -21px; top: 28px; }
.hl-agent-top { display: flex; align-items: center; gap: 8px; }
.hl-agent-icon { display: grid; place-items: center; width: 27px; height: 27px; flex: none; border-radius: 7px; color: #b56a42; background: #f7e4d7; }
.hl-agent-icon svg { width: 18px; height: 18px; }
.hl-agent-card b { font-size: 16px; }
.hl-agent-number { display: inline-block; font: 12px ui-monospace, monospace; color: var(--mut); margin-right: 7px; }
.hl-agent-card small { display: block; font-size: 14px; color: var(--mut); margin-top: 9px; line-height: 1.5; }
.hl-agent-state { margin-left: auto; flex: none; border-radius: 12px; padding: 3px 8px; background: color-mix(in srgb, #4381e5 12%, var(--bg)); font-size: 11px; color: #4381e5; }
.hl-agent-card[data-state="done"] .hl-agent-state { color: #25885a; background: color-mix(in srgb, #25885a 12%, var(--bg)); }
.hl-agent-card[data-state="needs"] { border-color: var(--amberline); background: var(--amberbg); }
.hl-agent-card[data-state="needs"] .hl-agent-state { color: #b77822; background: color-mix(in srgb, #b77822 12%, var(--bg)); }
.hl-agent-card[data-state="working"] { border-color: #739cde; }
.hl-agent-progress { margin-top: 12px; display: flex; align-items: center; gap: 10px; color: var(--mut); font-size: 12px; }
.hl-agent-progress i { flex: 1; height: 4px; background: var(--line); border-radius: 3px; overflow: hidden; }
.hl-agent-progress i::before { content: ''; display: block; width: var(--progress); height: 100%; background: #6795df; transition: width .4s; }
.hl-agent-detail { margin-top: 13px; padding-top: 12px; border-top: 1px solid var(--line); font-size: 14px; line-height: 1.6; color: var(--ink2); }
.hl-agent-detail span { display: block; }
.hl-agent-answers { display: flex; gap: 8px; margin-top: 10px; }
.hl-agent-answers span { border: 1px solid var(--line); border-radius: 16px; padding: 5px 13px; background: var(--bg); font-size: 13px; }
.hl-agent-answers .picked { background: var(--mine); color: var(--mineink); }
.hl-launches { display: grid; gap: 9px; margin-top: 12px; }
.hl-launches span { display: block; padding: 7px 10px; border-radius: 7px; background: var(--bg); font-size: 15px; }
.hl-conductor-note { margin: 12px 0 0; padding: 12px 15px; border: 1px solid var(--line); border-radius: 10px; color: var(--mut); font-size: 13px; line-height: 1.5; }
.hl-phone-agents { display: none; }
/* The cards set their own height: progress/summary rows must never run under the chat. */
.hl-phone.conducting .hl-pstage { display: flex; flex-direction: column; }
.hl-phone.conducting .hl-ps, .hl-phone.conducting .hl-pbar { flex: none; }
.hl-phone.conducting .hl-phone-agents { display: block; position: relative; flex: none; padding: 8px 14px; border-bottom: 1px solid var(--line); }
.hl-phone.conducting .hl-pcomp { position: relative; flex: none; }
.hl-phone-agents > b { display: block; font-size: 16px; margin: 0 0 8px; }
.hl-phone-agents .hl-agent-card { padding: 8px 10px; margin-bottom: 6px; border-radius: 10px; }
.hl-phone-agents .hl-agent-card::before, .hl-phone-agents .hl-agent-detail, .hl-phone-agents .hl-agent-answers { display: none; }
.hl-phone-agents .hl-agent-card b { font-size: 14px; }
.hl-phone-agents .hl-agent-icon { width: 22px; height: 22px; }
.hl-phone-agents .hl-agent-icon svg { width: 15px; height: 15px; }
.hl-phone-agents .hl-agent-card small { font-size: 11px; margin-top: 3px; }
.hl-phone-agents .hl-agent-progress { font-size: 10px; margin-top: 4px; }
.hl-phone.conducting .hl-pmsgs { position: relative; top: auto; bottom: auto; flex: 1; min-height: 0; }
.hl-phone.conducting .hl-pb { font-size: 16px; line-height: 21px; }
.hl-phone.conducting .hl-launches { display: none; }
.hl-phone.conducting .hl-ok { font-size: 15px; padding: 10px; }
.hl-phone.conducting .hl-btn { height: 34px; line-height: 32px; }
@media (prefers-reduced-motion: reduce) { .hl *, .hl *::before { animation: none !important; transition: none !important; } }

/* phone widths: the app's stacked layout, result above and chat below, sidebar folded */
.hl-mac.m { border-radius: 12px; } .m .hl-stage { width: 560px; height: 860px; border-radius: 18px; } .m .hl-side { display: none; }
.m .hl-main { left: 0; top: 0; right: 0; bottom: 0; border-radius: 0; } .m .hl-top { padding-left: 86px; } .m .hl-top .ib { display: none; } .m .hl-tl { top: 18px; }
.m .hl-pane { width: 100%; bottom: auto; height: 492px; border-right: 0; border-bottom: 1px solid var(--line); transform: translateY(-101%); } .m .hl-desk.open .hl-chat { left: 0; top: 492px; }
.m .hl-b, .m .hl-field, .m .hl-ok { font-size: 17px; } .m .hl-steps, .m .hl-btn { font-size: 15px; } .m .hl-b.me { max-width: 88%; } .m .hl-msgs { padding: 14px 16px 8px; gap: 9px; -webkit-mask: linear-gradient(transparent, #000 10px); mask: linear-gradient(transparent, #000 10px); } .m .hl-msgs > :first-child { margin-top: auto; }
.m .hl-top { font-size: 16px; } .m .hl-tabs span { font-size: 15px; }
.m .hl-page { width: 520px; margin-left: -260px; padding: 30px 32px; } .m .hl-page .sum { gap: 20px; padding: 18px 20px; } .m .hl-page .sum div:nth-child(3) { display: none; } .m .hl-page .hd, .m .hl-page .lg { font-size: 14px; } .m .hl-page .t div { grid-template-columns: 66px 1fr auto; font-size: 15px; height: 30px; } .m .hl-page .t span:nth-child(2) { display: none; }
.m .hl-app { width: 100%; padding: 20px; gap: 14px 18px; grid-template-columns: 1fr 226px; } .m .hl-app h3 { font-size: 34px; } .m .hl-ton { height: 146px; padding: 16px 18px; border-radius: 18px; } .m .hl-ton b { font-size: 23px; line-height: 26px; width: 120px; } .m .hl-ton em { margin-top: 3px; } .m .hl-ton svg { width: 180px; height: 180px; right: -62px; top: -16px; }
.m .hl-days { margin-top: 4px; } .m .hl-days div { height: 36px; grid-template-columns: 42px 1fr; padding: 0 2px; font-size: 15.5px; white-space: nowrap; } .m .hl-days em { display: none; } .m .hl-shop { padding: 16px 16px 0; border-radius: 18px; } .m .hl-it { height: 34px; }

.m .hl-desk.conductor .hl-chat { top: 0; left: 0 !important; right: 0; bottom: auto; height: 366px; }
.m .hl-desk.conductor .hl-chat::before { padding: 9px 16px; font-size: 18px; }
.m .hl-desk.conductor .hl-msgs { padding: 10px 16px; gap: 9px; }
.m .hl-desk.conductor .hl-b { font-size: 17px; padding: 10px 14px; }
.m .hl-desk.conductor .hl-pane { top: 366px; height: 446px; bottom: 0; width: 100%; border-left: 0; border-top: 1px solid var(--line); }
.m .hl-conductor { padding: 12px 18px; }
.m .hl-conductor h3 { font-size: 21px; }
.m .hl-conductor > p { margin: 2px 0 9px; font-size: 13px; }
.m .hl-agent-card { padding: 10px 12px; margin-bottom: 8px; }
.m .hl-agent-card small { margin-top: 4px; font-size: 13px; }
.m .hl-agent-progress { margin-top: 5px; }
.m .hl-agent-detail, .m .hl-conductor-note { display: none; }
.m .hl-agent-answers { margin-top: 6px; }
.m .hl-agent-answers span { padding: 3px 10px; }
`
  const st = document.createElement('style'); st.textContent = css; document.head.append(st)

  const h = (html) => { const t = document.createElement('template'); t.innerHTML = html.trim(); return t.content.firstElementChild }
  const svg = (d, vb = 16) => `<svg viewBox="0 0 ${vb} ${vb}">${d}</svg>`
  const FOLDER = svg('<path d="M2 4.5c0-.8.6-1.4 1.4-1.4h3l1.4 1.5h4.8c.8 0 1.4.6 1.4 1.4v5.6c0 .8-.6 1.4-1.4 1.4H3.4c-.8 0-1.4-.6-1.4-1.4z"/>')
  const GLOBE = svg('<circle cx="8" cy="8" r="6"/><path d="M2 8h12M8 2c2 2 2 10 0 12M8 2c-2 2-2 10 0 12"/>')
  const UP = svg('<path d="M8 13.5V3M3.5 7.2 8 2.7l4.5 4.5"/>'), DOWN = svg('<path d="M4 6l4 4 4-4"/>'), TICK = svg('<path d="M3 8.5l3.4 3.3L13 4.6"/>')
  const CLAUDE = '<svg class="hl-claude" viewBox="0 0 24 24"><use href="#mk-claude"/></svg>'
  const PH = (t) => `<div class="tx">${CLAUDE}<span class="hl-ph">${t}</span></div>`

  /* ---------- what gets made ---------- */
  const ROWS = [['3 Nov', 'CP Comboios', 'Train to Porto', '62.40'], ['3 Nov', 'Hotel Infante Sagres', 'Porto, 2 nights', '238.00'], ['4 Nov', 'Cantinho do Avillez', 'Client lunch', '84.50'], ['5 Nov', 'Bolt', 'Client visits', '31.80'],
    ['12 Nov', 'TAP Air Portugal', 'Flights to Madrid', '430.00'], ['12 Nov', 'Room Mate Alba', 'Madrid, 1 night', '142.00'], ['13 Nov', 'Sala de Despiece', 'Client dinner', '96.20'], ['13 Nov', 'Cabify', 'Airport transfers', '58.00'], ['19 Nov', 'Staples', 'Labels and bags', '47.90'],
    ['24 Nov', 'Galp', 'Fuel, Faro trip', '88.60'], ['24 Nov', 'Via Verde', 'Tolls', '42.40'], ['25 Nov', 'Hotel Faro', 'Faro, 1 night', '54.00'], ['25 Nov', 'Pastelaria Gardy', 'Coffee tasting', '36.00'], ['28 Nov', 'Vodafone', 'Roaming', '74.60']]
  const CATS = [['Travel', 48, '713.20', '#1d1d1f'], ['Hotels', 29, '434.00', '#6e6e73'], ['Client meals', 15, '216.70', '#a8a8ad'], ['Office and other', 8, '122.50', '#d5d5da']]
  const PDF = `<div class="hl-tabs"><span>${GLOBE}November expenses.pdf</span></div>
    <div class="hl-pdfbar"><span>November expenses</span><span><em>1</em>/ 1</span><span>${svg('<path d="M8 2.5v8M4.8 7.6 8 10.8l3.2-3.2M3 13.4h10"/>')}${svg('<path d="M4.5 6V2.5h7V6M4.5 11.5H2.5V6h11v5.5h-2M4.5 9.5h7v4h-7z"/>')}</span></div>
    <div class="hl-pdf"><div class="hl-page"><div class="hd"><span>Expense report</span><span>Sam Rivera</span></div><h3>November expenses</h3>
      <div class="sum"><div><small>To pay back</small><b>€1,486.40</b></div><div><small>Receipts</small><b>14</b></div><div><small>Trips</small><b>3</b></div><div><small>VAT back</small><b>€211.18</b></div></div>
      <div class="bar">${CATS.map((c) => `<i style="flex:${c[1]};background:${c[3]}"></i>`).join('')}</div>
      <div class="lg">${CATS.map((c) => `<div><i style="background:${c[3]}"></i>${c[0]}<b>€${c[2]}</b></div>`).join('')}</div>
      <div class="t">${ROWS.map((r) => `<div><span>${r[0]}</span>${r[1]}<span>${r[2]}</span><em>€${r[3]}</em></div>`).join('')}<div class="tot"><span></span>Total<span></span><em>€1,486.40</em></div></div>
    </div></div>`
  /* a bowl of spaghetti from above, in greys: noodles are arcs laid at even turns */
  const noodles = Array.from({ length: 46 }, (_, i) => {
    const a = i * 2.39996, r = 10 + (i * 37 % 40), x = 100 + Math.cos(a) * r * .55, y = 100 + Math.sin(a) * r * .55, R = 16 + (i * 29 % 30)
    const p = (t) => `${(x + Math.cos(t) * R).toFixed(1)} ${(y + Math.sin(t) * R * .86).toFixed(1)}`
    return `<path d="M${p(a)}A${R} ${(R * .86).toFixed(1)} 0 1 1 ${p(a + 4.4)}" stroke="${['#f4f4f5', '#dcdcdf', '#c4c4c9', '#ececee'][i % 4]}"/>`
  }).join('')
  const leaf = (x, y, r) => `<g transform="translate(${x} ${y}) rotate(${r})" stroke-width="1"><path d="M0-15C9-9 10 5 0 15-10 5-9-9 0-15z" fill="#3a3a3e" stroke="#1d1d1f"/><path d="M0-12V12" stroke="#8a8a90"/></g>`
  const lemon = (x, y) => `<g transform="translate(${x} ${y})" stroke="#77777d" stroke-width="1.2"><circle r="13" fill="#fafafa"/><circle r="10" fill="#d9d9dd" stroke="none"/><path d="M0-10V10M-8.7-5 8.7 5M-8.7 5 8.7-5" stroke="#fafafa" stroke-width="1.6"/></g>`
  const BOWL = `<svg viewBox="0 0 200 200"><circle cx="100" cy="100" r="94" fill="#f7f7f8" stroke="none"/><circle cx="100" cy="100" r="76" fill="#d2d2d7" stroke="none"/><circle cx="100" cy="100" r="72" fill="#a9a9af" stroke="none"/><g stroke-width="4.6">${noodles}</g>${lemon(72, 82)}${lemon(88, 128)}${leaf(112, 88, 35)}${leaf(126, 98, 100)}${leaf(110, 104, -30)}</svg>`
  const DAYS = [['Tue', 'Chicken tray bake', 45], ['Wed', 'Lentil soup', 30], ['Thu', 'Baked salmon', 25], ['Fri', 'Homemade pizza', 40], ['Sat', 'Bean tacos', 30], ['Sun', 'Roast vegetables', 50]]
  const ITEMS = ['Spaghetti', 'Lemons', 'Basil', 'Chicken thighs', 'Red lentils', 'Salmon', 'Pizza dough', 'Mozzarella', 'Black beans', 'Tortillas', 'Peppers', 'Carrots']
  const day = (d) => `<div><span>${d[0]}</span>${d[1]}<em>${d[2]} min</em></div>`
  const APP = `<div class="hl-tabs"><span>${GLOBE}Dinners</span></div><div class="hl-app"><h3>Dinners <small>this week, for four</small></h3>
      <div><div class="hl-ton">${BOWL}<small>Tonight</small><b>Lemon spaghetti</b><em>25 min</em></div><div class="hl-days">${DAYS.map(day).join('')}</div></div>
      <div class="hl-shop"><h4>Shopping <small>0 of 12</small></h4>${ITEMS.map((t) => `<div class="hl-it"><i>${TICK}</i><span>${t}</span></div>`).join('')}</div></div>`

  /* ---------- the window ---------- */
  const recents = [['report', 'November expenses', 'Home'], ['dinners', 'Dinners this week', 'Home'], ['', 'Birthday invitation', 'Family'], ['', 'Find a dentist nearby', 'Home'], ['', 'Rename the holiday photos', 'Family']]
  const mac = h(`<div class="hl hl-mac"><div class="hl-stage">
    <div class="hl-tl"><i style="background:#ff5f57"></i><i style="background:#febc2e"></i><i style="background:#28c840"></i></div>
    <div class="hl-side"><div class="hl-ws"><span class="av"></span><span><b>Personal</b><small>2 projects</small></span>${DOWN}</div>
      <div class="r">${svg('<circle cx="8" cy="8" r="2.8"/><path d="M8 1.8v1.4M8 12.8v1.4M1.8 8h1.4M12.8 8h1.4M3.6 3.6l1 1M11.4 11.4l1 1M3.6 12.4l1-1M11.4 4.6l1-1"/>')}Today</div><div class="r">${svg('<circle cx="8" cy="8" r="6"/><path d="M8 4.6V8l2.4 1.6"/>')}Routines</div>
      <div class="h">RECENTS</div>${recents.map((r) => `<div class="c" data-c="${r[0]}">${FOLDER}<span>${r[1]}<small>${r[2]}</small></span></div>`).join('')}
      <div class="h">PROJECTS</div><div class="r">${FOLDER}Home</div><div class="r">${FOLDER}Family</div></div>
    <div class="hl-main"><div class="hl-top"><span class="ib">${FOLDER}</span><span class="ib">${svg('<path d="M2.5 4.5l1 1 2-2M2.5 10.5l1 1 2-2M7.8 4.5h5.7M7.8 10.5h5.7"/>')}</span><span class="ib" data-k="globe">${GLOBE}</span><span class="fo">${FOLDER}</span><span class="p">Home ›</span><b data-k="title"></b></div>
      <div class="hl-desk hl-fade" data-k="desk"><div class="hl-pane" data-k="pane"></div>
        <div class="hl-chat"><div class="hl-msgs" data-k="msgs"></div><div class="hl-comp"><div class="hl-field" data-k="field"></div><span class="hl-send" data-k="send">${UP}</span></div></div></div></div>
  </div></div>`)

  /* ---------- the iPhone ---------- */
  const phone = h(`<div class="hl hl-phone" aria-hidden="true"><div class="hl-screen"><div class="hl-pstage">
    <div class="hl-ps"><span>9:41</span><span><svg width="18" height="12" viewBox="0 0 18 12" style="fill:currentColor;stroke:none"><rect y="8" width="3" height="4" rx="1"/><rect x="5" y="5.5" width="3" height="6.5" rx="1"/><rect x="10" y="3" width="3" height="9" rx="1"/><rect x="15" width="3" height="12" rx="1"/></svg><svg width="27" height="13" viewBox="0 0 27 13" style="stroke:none"><rect x=".5" y=".5" width="23" height="12" rx="3.5" stroke="currentColor" stroke-width="1" opacity=".4"/><rect x="2" y="2" width="20" height="9" rx="2" fill="currentColor"/></svg></span></div>
    <div class="hl-pbar"><i>${svg('<path d="M10 3 5 8l5 5"/>')}</i><b data-k="ptitle"></b><small>Home</small><i>${svg('<path d="M3.5 8h.01M8 8h.01M12.5 8h.01"/>')}</i></div>
    <div class="hl-phone-agents" data-k="pagents"></div><div class="hl-pmsgs hl-fade" data-k="pmsgs"></div>
    <div class="hl-pcomp"><i>${svg('<path d="M8 3v10M3 8h10"/>')}</i><div class="hl-pfield" data-k="pfield"></div><i data-k="psend">${UP}</i></div>
    <div class="hl-plist hl-fade" data-k="plist"><h5>Chats</h5>${recents.slice(2).concat([['', 'Cancel the gym', 'Home'], ['', 'Quiz for Saturday', 'Family'], ['', 'Compare broadband', 'Home']]).map((r) => `<div>${FOLDER}<span><b>${r[1]}</b><small>${r[2]}</small></span></div>`).join('')}</div>
  </div></div><img src="shots/iphone-frame-600.webp" alt="" width="600" height="1227"></div>`)

  const k = (root, name) => root.querySelector(`[data-k="${name}"]`)
  const desk = k(mac, 'desk'), pane = k(mac, 'pane'), msgs = k(mac, 'msgs'), field = k(mac, 'field'), send = k(mac, 'send'), globe = k(mac, 'globe')
  const pmsgs = k(phone, 'pmsgs'), pfield = k(phone, 'pfield'), psend = k(phone, 'psend'), plist = k(phone, 'plist')

  const fit = () => {
    mac.classList.toggle('m', narrow.matches)
    mac.firstElementChild.style.transform = `scale(${mac.clientWidth / (narrow.matches ? 560 : 1440)})`
    const s = phone.firstElementChild
    if (s.clientWidth) s.firstElementChild.style.transform = `scale(${s.clientWidth / 402})`
    msgs.scrollTop = msgs.scrollHeight
  }

  /* ---------- small moves ---------- */
  let stopped = false, visible = false, gen = 0
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
  const step = (s) => { mock.dataset.step = s }
  const say = (box, el) => {
    el.classList.add('hl-in'); box.append(el)
    if (box.scrollHeight > box.clientHeight + 1) box.scrollTo({ top: box.scrollHeight, behavior: 'smooth' })
    return el
  }
  const bubble = (html, me) => h(`<div class="hl-b${me ? ' me' : ''}">${html}</div>`)
  const pbubble = (html, me) => h(`<div class="hl-pb${me ? ' me' : ''}">${html}</div>`)
  const both = (html, me, short) => { say(msgs, bubble(html, me)); say(pmsgs, pbubble(short || html, me)) }
  const receipts = (n) => h(`<div class="hl-thumbs">${Array.from({ length: n }, (_, i) => `<span class="hl-rcp">${[0, 90, 60 + i * 7, 80, 0].map((w) => `<i${w ? ` style="width:${w}%"` : ''}></i>`).join('')}</span>`).join('')}<span class="hl-more">+${14 - n}</span></div>`)
  const working = (box) => say(box, h('<div class="hl-steps"><span class="hl-spin"></span>Working</div>'))
  const finished = (els, html) => { for (const el of els) el.innerHTML = html }
  const idle = () => { field.innerHTML = PH('Message Claude…'); send.classList.remove('on') }
  const pidle = () => { pfield.innerHTML = '<span class="hl-ph">Message Claude…</span>'; pfield.classList.remove('long'); psend.classList.remove('on') }
  const type = async (out, text, my) => {
    for (let i = 1; i <= text.length; i++) {
      if (my !== gen) return
      out.textContent = text.slice(0, i)
      await sleep(text[i - 1] === ' ' ? 34 : 18 + Math.random() * 14)
    }
  }
  const typeMac = (text, my) => {
    field.querySelector('.hl-ph').replaceWith(h('<span><span data-k="typed"></span><span class="hl-car"></span></span>'))
    send.classList.add('on')
    return type(k(field, 'typed'), text, my)
  }
  const show = (html) => { pane.innerHTML = html; desk.classList.add('open'); globe.classList.add('on') }
  const press = async (el) => { el.append(h('<span class="hl-touch"></span>')); await sleep(180); el.classList.add('pick') }

  /* a fresh chat on both screens */
  const open = (id, title) => {
    desk.classList.toggle('conductor', id === 'conductor')
    phone.classList.toggle('conducting', id === 'conductor')
    desk.classList.add('snap'); desk.classList.remove('open'); globe.classList.remove('on')
    void desk.offsetWidth; desk.classList.remove('snap')
    pane.replaceChildren(); msgs.replaceChildren(); pmsgs.replaceChildren(); idle(); pidle()
    for (const c of mac.querySelectorAll('.hl-side .c')) c.classList.toggle('sel', c.dataset.c === id)
    k(mac, 'title').textContent = title; k(phone, 'ptitle').textContent = title
  }
  const fadeTo = async (id, title) => {
    desk.classList.add('hl-gone'); pmsgs.classList.add('hl-gone'); await sleep(360)
    open(id, title); desk.classList.remove('hl-gone'); pmsgs.classList.remove('hl-gone'); await sleep(360)
  }

  // Cards use the app's topic tile, session number, state pill and progress meter.
  const topic = [svg('<path d="M4 2v5M2 2v4c0 2 4 2 4 0V2M4 8v6M11 2v12M11 2c-3 3-3 6 0 6"/>'), svg('<path d="M4 2h7l2 2v10H3V2zM6 6h4M6 9h4M6 12h3"/>'), svg('<rect x="2" y="4" width="12" height="10" rx="2"/><path d="M2 7h12M5 2v4M11 2v4"/>')];
  const agentCard = (id, name, state, status, progress, summary, detail) => `<div class="hl-agent-card" data-agent="${id}" data-state="${state}" style="--progress:${progress}%">
    <div class="hl-agent-top"><span class="hl-agent-icon">${topic[id - 101]}</span><b>${name}</b><span class="hl-agent-state">${status}</span></div>
    <small><span class="hl-agent-number">#${id}</span>${summary}</small>
    <div class="hl-agent-progress"><i></i><span>${progress}%</span></div>${detail}</div>`;
  const syncAgents = () => { k(phone, 'pagents').innerHTML = '<b>Agents · 3</b>' + pane.querySelector('.hl-agent-list').innerHTML; };
  const updateAgent = (id, state, status, progress, summary) => {
    const card = pane.querySelector(`[data-agent="${id}"]`);
    card.dataset.state = state; card.style.setProperty('--progress', progress + '%');
    card.querySelector('.hl-agent-state').textContent = status;
    card.querySelector('.hl-agent-progress span').textContent = progress + '%';
    card.querySelector('small').innerHTML = `<span class="hl-agent-number">#${id}</span>${summary}`;
    syncAgents();
  };
  const conductor = () => {
    open('conductor', 'Main · Conductor');
    desk.classList.remove('hl-gone'); pmsgs.classList.remove('hl-gone');
    plist.classList.add('hl-gone');
    both('Help me get ready for the week. Plan dinners for four, sort these receipts, and make a birthday invitation.', true);
    both('I’ll split that into three jobs. You can follow everything here.<div class="hl-launches"><span>#101 · Dinners this week</span><span>#102 · November expenses</span><span>#103 · Birthday invitation</span></div>');
    both('Keep dinners under 40 minutes. The party is on Saturday.', true);
    both('Got it. The dinner agent is planning quick meals, and the receipts agent has read 9 of 14 receipts.');
    both('The invitation agent needs one detail: what time should the party start?');
    const ask = '<div class="hl-ok" data-k="party-ask"><p><b>#103 · Party time</b></p><div><span class="hl-btn yes">3 pm</span><span class="hl-btn">5 pm</span></div></div>';
    say(msgs, h(ask)); say(pmsgs, h(ask));
    pane.innerHTML = `<div class="hl-conductor"><h3>Agents <span>3</span></h3><p>Home · Your week, coming together</p><div class="hl-agent-list">
      ${agentCard(103, 'Birthday invitation', 'needs', 'Needs you', 50, 'What time should the party start?', '<div class="hl-agent-detail"><span>✓ Saturday · Invitation drafted</span><span>One answer, then the agent can finish.</span></div><div class="hl-agent-answers"><span>3 pm</span><span>5 pm</span></div>')}
      ${agentCard(101, 'Dinners this week', 'working', 'Working', 75, 'Choosing quick meals for four.', '<div class="hl-agent-detail"><span>✓ Seven dinners planned</span><span>✓ All under 40 minutes</span><span>Building your shopping list…</span></div>')}
      ${agentCard(102, 'November expenses', 'working', 'Working', 64, '9 of 14 receipts sorted.', '<div class="hl-agent-detail"><span>✓ Travel and meals grouped</span><span>Checking totals against each receipt…</span></div>')}
    </div><div class="hl-conductor-note">Each job has its own agent. Main brings the results and questions back to you.</div></div>`;
    desk.classList.add('open'); // An agents list, not a browser pane: leave the globe unselected.
    field.innerHTML = PH('Message Main…'); pfield.innerHTML = '<span class="hl-ph">Message Main…</span>';
    syncAgents(); step('conductor');
    msgs.scrollTop = msgs.scrollHeight; pmsgs.scrollTop = pmsgs.scrollHeight;
  };

  /* ---------- the story ---------- */
  const ask1 = 'Turn these receipts into my expense report and email it to Marta in finance.'
  const send1 = () => { idle(); say(msgs, receipts(5)); say(pmsgs, receipts(4)); both(ask1, true); plist.classList.add('hl-gone') }
  const play = async (first) => {
    const my = ++gen, live = () => my === gen && !stopped

    conductor();
    await sleep(2200); if (!live()) return;
    updateAgent(101, 'done', 'Done', 100, 'Seven dinners and a shopping list are ready.');
    pane.querySelector('[data-agent="101"] .hl-agent-detail').innerHTML = '<span>✓ Seven dinners · Ready to open</span><span>✓ Shopping list · 12 ingredients</span>';
    both('Your dinner plan is ready: seven quick meals and a shopping list.');
    step('conductor-done');
    await sleep(2200); if (!live()) return;
    for (const box of [msgs, pmsgs]) box.querySelector('[data-k="party-ask"]')?.remove();
    both('Saturday at 3 pm, please.', true);
    const answers = pane.querySelector('[data-agent="103"] .hl-agent-answers');
    answers.firstElementChild.classList.add('picked');
    updateAgent(103, 'working', 'Working', 75, 'Your answer: Saturday at 3 pm.');
    both('Passed 3 pm to the invitation agent. It’s adding the time now.');
    step('conductor-answered');
    await sleep(2200); if (!live()) return;
    updateAgent(103, 'done', 'Done', 100, 'Saturday, 3 pm · Invitation ready.');
    pane.querySelector('[data-agent="103"] .hl-agent-detail').innerHTML = '<span>✓ Your answer added · Saturday at 3 pm</span><span>✓ Ready to share when you want</span>';
    updateAgent(102, 'working', 'Working', 93, 'All 14 receipts checked. Writing your report.');
    both('The invitation is ready too. I’ll open the expense report next.');
    step('conductor-ready');
    await sleep(3600); if (!live()) return;
    await fadeTo('report', 'November expenses'); if (!live()) return;
    send1(); working(msgs); working(pmsgs);
    first = true;

    /* 1. receipts in, one PDF out, sent */
    let w = []
    if (first) w = [...mock.querySelectorAll('.hl-steps')] // already asked and working when the page opens
    else {
      step('start'); plist.classList.remove('hl-gone')
      await fadeTo('report', 'November expenses'); if (!live()) return
      field.prepend(receipts(5)); for (const [i, el] of [...field.querySelectorAll('.hl-thumbs > *')].entries()) { el.classList.add('hl-in'); el.style.animationDelay = i * 60 + 'ms' }
      await sleep(700); if (!live()) return
      await typeMac(ask1, my); if (!live()) return
      step('ask'); await sleep(400); send1()
      await sleep(450); if (!live()) return
      w = [working(msgs), working(pmsgs)]
    }
    await sleep(first ? 1300 : 2100); if (!live()) return
    finished(w, '<b>15 steps</b> Reading ×14 · Writing')
    show(PDF); await sleep(700); if (!live()) return
    both('Your expense report is ready: <b>€1,486.40</b>, with all 14 receipts.')
    step('report'); await sleep(1500); if (!live()) return
    // the page is shorter than the pane only on a computer: on a phone, read on past the title
    if (narrow.matches) { const p = pane.querySelector('.hl-page'); p.style.transform = `translateY(${-p.querySelector('.sum').offsetTop - 2}px)` }
    const card = (who) => h(`<div class="hl-ok"><p>${who} an email to Marta with the report</p><div><span class="hl-btn yes">Allow</span><span class="hl-btn">Deny</span></div></div>`)
    const a = [say(msgs, card('Wants to send')), say(pmsgs, card('Claude wants to send'))]
    step('approve'); await sleep(2700); if (!live()) return
    await press(a[narrow.matches ? 0 : 1].querySelector('.yes')); a.forEach((c) => c.querySelector('.yes').classList.add('pick'))
    await sleep(650); if (!live()) return
    a.forEach((c) => c.remove()); both('Sent to Marta.')
    step('sent'); await sleep(2300); if (!live()) return

    /* 2. an app of your own, changed by asking */
    await fadeTo('dinners', 'Dinners this week'); if (!live()) return
    const ask2 = 'Plan our dinners for the week, with a shopping list I can tick off.'
    await typeMac(ask2, my); if (!live()) return
    await sleep(350); idle(); both(ask2, true)
    await sleep(450); if (!live()) return
    w = [working(msgs), working(pmsgs)]
    await sleep(1900); if (!live()) return
    finished(w, '<b>2 steps</b> Writing · Opening')
    show(APP); await sleep(700); if (!live()) return
    both('Here’s your week, with everything to buy.')
    step('app'); await sleep(1300)
    const items = [...pane.querySelectorAll('.hl-it')], count = pane.querySelector('.hl-shop small')
    for (const [n, i] of [0, 1, 2].entries()) {
      if (!live()) return
      items[i].firstElementChild.append(h('<span class="hl-touch"></span>')); await sleep(160)
      items[i].classList.add('on'); count.textContent = `${n + 1} of 12`; await sleep(420)
    }
    await sleep(500); if (!live()) return
    const ask3 = 'No fish on Thursday, please.'
    if (narrow.matches) await typeMac(ask3, my)
    else {
      pfield.innerHTML = '<span><span data-k="typed"></span><span class="hl-car"></span></span>'; psend.classList.add('on')
      setTimeout(() => { if (live()) pfield.classList.toggle('long', pfield.firstElementChild.offsetWidth > 215) }, 700)
      await type(k(pfield, 'typed'), ask3, my)
    }
    if (!live()) return
    await sleep(300); idle(); pidle(); both(ask3, true)
    await sleep(350); w = [working(msgs), working(pmsgs)]
    await sleep(1300); if (!live()) return
    w.forEach((el) => el.remove())
    const thu = pane.querySelectorAll('.hl-days div')[2]
    thu.outerHTML = day(['Thu', 'Mushroom risotto', 35]).replace('<div>', '<div class="new hl-in">')
    items[5].lastElementChild.textContent = 'Mushrooms'; items[5].classList.add('hl-in')
    both('Thursday is mushroom risotto now. The shopping list changed too.')
    step('changed'); await sleep(4200)
  }
  const loop = async () => {
    let first = true
    while (!stopped) {
      if (!visible || document.hidden) { await sleep(400); continue }
      await play(first); first = false
    }
  }

  /* ---------- start ---------- */
  const alt = 'Superagent: Main delegates dinners, an expense report and a birthday invitation to three agents, showing their working, done and needs-you states, with the same chat on iPhone.'
  mac.setAttribute('role', 'img'); mac.setAttribute('aria-label', alt || 'Superagent finishing everyday jobs')
  win.append(mac); win.after(phone)
  mock.classList.add('live')
  conductor(); fit()
  new ResizeObserver(fit).observe(mock)
  new IntersectionObserver((es) => { visible = es[0].isIntersecting }, { threshold: 0.15 }).observe(mock)
  reduce.addEventListener('change', () => {
    if (!reduce.matches || stopped) return
    stopped = true; gen++
    conductor(); fit()
  })
  if (!reduce.matches) loop()
})()
