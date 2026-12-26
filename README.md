# Apex Horizon: Skyway Rush 🏎️☀️

**Play Live Now / العب مباشرة:**  
👉 **https://apex-horizon-racer-owwt6zv4aa-nw.a.run.app**

A natural daytime 3D hypercar & stunt racing web game inspired by canyon mountain roads, grooved orange mega-ramps, giant 360° vertical loops, coastal skyways, twin hot air balloons, and pink smoke finish lines.

## ✨ Features

- **Natural Daytime 3D Environments (Three.js / WebGL)**
  - **Sierra Canyon Skyway**: Winding pine-forest canyon road → grooved orange stunt ramp → sky jump → **360° vertical corkscrew loop** → coastal skyway with cyan boost gates & `"APEX"` arches → giant final jump between twin red/white hot air balloons → finish line with animated pink smoke flares.
  - **Red Rock Ridge** & **Pacific Coast Skyway** tracks.
- **Car Builder (Design from Scratch)**
  - Choose between 4 hypercar chassis (`Valkyrie AMR Pro`, `Apex GT-R`, `Horizon Spyder RS`, `Track Proto X`).
  - Customize primary & accent colors, paint finish (`metallic`, `matte`, `pearl`, `carbon`), racing liveries, rear spoilers (`lip`, `gt_wing`, `swan_neck`), front splitters, extreme venturi diffusers, rims, ride height, and body width.
- **Tire Shop & Performance Upgrades**
  - 6 tire compounds (`Street Eco`, `Sport Grip`, `Drift Pro`, `Semi-Slick`, `Racing Slick`, `Hyper Track X`) with real physics impact on grip, drift slip control, launch traction, aero drag, and PI rating.
  - 7 upgrade categories (`Engine`, `Twin Turbo`, `Gearbox`, `Suspension`, `Brakes`, `Nitro`, `Weight Cut`) levels 0–5.
- **Smart Tier / PI Hybrid Matchmaking (Online + AI)**
  - Every car build receives a deterministic **Performance Index (PI 100–999)** and **Tier (`D` / `C` / `B` / `A` / `S` / `X`)**.
  - Online matchmaking over WebSockets groups human players within `±95 PI` on the same track and automatically fills remaining grid seats (up to 6 racers) with balanced AI rivals.
- **Skill Chain & Procedural Audio**
  - Live combo multiplier (`x1.0` to `x6.0`) rewarding `Awesome/Ultimate Speed`, `Drafting`, `Great Pass`, `Ultimate Air`, `Two Wheels`, `Drift King`, `Clean Racing`, and `Landscaping`.
  - Procedural Web Audio V12 engine harmonics, turbo whistle, boost surges, landing thumps, and finish fanfare.
- **Server-Authoritative Persistence & Security**
  - Express + Firebase Admin SDK transactions validate catalog prices, owned parts/tires, server-computed PI/tier, and race session timing before updating profiles, custom cars, or the authenticated global leaderboard.

## 🎮 Controls

- **Keyboard:** `W` / `↑` Gas · `S` / `↓` Brake · `A` / `D` or `←` / `→` Steer · `Space` Drift · `Shift` Nitro · `C` Camera toggle
- **Mobile / Touch:** Built-in touch buttons (auto-accelerate enabled on touchscreens)
- **Gamepad / Steering Wheel:** Supported via Browser Gamepad API (e.g., Logitech G29/G923, Xbox/PS controllers)

## 🛠️ Local Development

```bash
npm install
npm run build
npm start
```

Server listens on `http://localhost:8080`.
