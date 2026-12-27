# Apex Horizon: Skyway Rush 🏎️☀️

**Play Live Now / العب مباشرة:**  
👉 **https://apex-horizon-racer-owwt6zv4aa-nw.a.run.app**

A natural daytime 3D hypercar & stunt racing web game inspired by canyon mountain roads, grooved orange mega-ramps, giant 360° vertical loops, coastal skyways, twin hot air balloons, and pink smoke finish lines.

## ✨ Features (v2 Automotive Realism Overhaul)

- **12-Technique PBR Graphics Pipeline & 3 Quality Tiers (`Performance` / `Balanced` / `Quality`)**
  - Procedural FBM & Voronoi textures, 3×3 Sobel tangent-space Normal Maps, calibrated Roughness & Ambient Occlusion maps, soft PCF directional sun shadows, backlit foliage Subsurface Scattering (SSS), daytime coastal HDR PMREM reflections, animated coastal Water Caustics, subtle natural Fresnel rim lighting, aerial Volumetric Haze/Fog, selective HDR Emissive Bloom (`UnrealBloomPass`, bypassed on `Performance`), and **ACES Filmic Tone Mapping**.
- **Sculpted 3D Vehicles, True 3D Wheels & Coastal Paddock Showroom**
  - Parametric spline-lofted hypercar bodywork across all 4 chassis (`Valkyrie AMR Pro`, `Apex GT-R`, `Horizon Spyder RS`, `Track Proto X`) with visible cabin interiors, swept LED headlights, full-width taillight/reverse bars, mirrors, door handles, honeycomb grilles, carbon splitters/diffusers, titanium exhausts, and curved airfoil spoilers.
  - Contoured `LatheGeometry` treaded tires, multi-spoke alloy rims with 5 lug nuts, cross-drilled brake discs, and stationary painted calipers.
  - Sunlit coastal mountain paddock showroom with 5 Showcase Camera angles (`Overview`, `Front`, `Rear`, `Wheel`, `Side`).
- **Realistic Roads, Dynamic Tire Marks & Living Daytime Worlds**
  - **Sierra Canyon Skyway**, **Red Rock Ridge**, and **Pacific Coast Skyway** upgraded with matte aggregate asphalt, lane markings, FIA red/white apex kerbs, gravel/dirt shoulders, wet coastal mist patches, steel guardrails, viaduct piers, street lamps, chevron bend signs, modernist pit pavilions, stratified canyon cliffs, multi-tier pines, caustic ocean, hot air balloons, and pink finish flares.
  - **Pooled Dynamic Tire Marks System**: slip-, lock-, drift-, and wheel-spin-driven 4-wheel ribbon marks across `asphalt`, `wet_asphalt`, `dirt`, `orange_ramp`, and `skyway` with gradual fade-out.
- **Simcade Vehicle Physics, 4-Wheel Suspension & Surface-Aware VFX**
  - Vehicle mass, engine torque curve, 7-speed automatic transmission + Reverse (`R`), differential, 4-wheel spring-damper suspension with realistic squat/dive/roll weight transfer, speed-sensitive steering, handbrake drift, aero drag/downforce, and pooled instanced VFX (tire smoke, dirt dust, gravel chips, water spray, collision sparks).
  - 4 Driving Cameras (`Chase`, `Close Chase`, `Hood`, `Cockpit`) toggleable via `C`.
- **Extended Car Builder, Tire Shop & Performance Upgrades**
  - Customize chassis, primary & accent colors, paint finish (`metallic`, `matte`, `pearl`, `carbon`), racing liveries, front/rear bumpers, exhaust styles, spoilers, splitters, diffusers, window tint, headlight tint, brake caliper color, rims, ride height, and body width.
  - 6 tire compounds (`Street Eco` → `Hyper Track X`) and 7 upgrade categories (`Engine`, `Twin Turbo`, `Gearbox`, `Suspension`, `Brakes`, `Nitro`, `Weight Cut`) levels 0–5.
- **Smart Tier / PI Hybrid Matchmaking (Online + AI)**
  - Deterministic **Performance Index (PI 100–999)** & **Tier (`D`–`X`)** WebSocket matchmaking (`±95 PI`) with automatic balanced AI grid fill.
- **Procedural Audio & Server-Authoritative Persistence**
  - Procedural Web Audio V12 harmonics, turbo whistle, gear-shift pops, slip-driven tire screech, landing thumps, and finish fanfare.
  - Express + Firebase Admin SDK transactions validate catalog prices, owned parts/tires, PI/tier, and race timing on Firestore.

## 🎮 Controls

- **Keyboard:** `W` / `↑` Gas · `S` / `↓` Brake & Reverse (`R`) · `A` / `D` or `←` / `→` Steer · `Space` Handbrake Drift · `Shift` Nitro · `C` Cycle Camera (`Chase` / `Close` / `Hood` / `Cockpit`)
- **Mobile / Touch:** Built-in touch buttons (auto-accelerate enabled on touchscreens)
- **Gamepad / Steering Wheel:** Supported via Browser Gamepad API (e.g., Logitech G29/G923, Xbox/PS controllers)

## 🛠️ Local Development

```bash
npm install
npm run build
npm start
```

Server listens on `http://localhost:8080`.
