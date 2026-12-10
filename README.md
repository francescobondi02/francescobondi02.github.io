<img src="assets/icon.svg" width="64" height="64" alt="">

# Francesco Bondi — Voxel World & Portfolio

Interactive 3D voxel diorama portfolio built with **Three.js + TypeScript + Vite** (`base: './'`) for static hosting on **GitHub Pages** and zero-rewrite migration to a custom domain.

## Features

- **8 Ascending Voxel Islands**: Ravenna Roots (Age 6 Piano & 60s–90s Icons), High School PhysicsNova Lab, 2020 Lockdown Guitar & MACCHINA BOND, Politecnico di Milano (110/110L & Beccaccino), TUM Munich Exchange (English Exams & Oktoberfest), ETH Zurich (Robotics MSc, Alpine Skis & ML Visualization), Amazon Madrid ("Inclined" Multi-Agent SDE), and Microsoft Spatial AI Summit.
- **Soft-Gated Ladders + Always-Open Fast Travel**: Explore an island for 5 seconds or interact with any prop to build the next ladder; recruiters can jump to any island via **World Map (`M`)** or open the full **2D CV & Projects (`C`)** drawer in 1 click.
- **Live Music & Web Audio Instruments**: Playable voxel piano, guitar chord strummer, and summit synth (`Z X C V B` or click/tap), plus embedded **Spotify (`MACCHINA BOND`)** dock that auto-ducks island ambient audio on play.
- **Controls**: `WASD` / Arrow keys on desktop, virtual thumb joystick on mobile, mouse wheel zoom, and click/`E` on 3D props.

## Commands

```sh
npm install
npm run dev      # local dev server
npm test         # navigation & ladder unit tests
npm run build    # strict typecheck + production bundle in dist/
```

## GitHub Pages & Custom Domain

1. Push `main` to GitHub and set **Settings → Pages → Source: GitHub Actions** (`.github/workflows/deploy.yml`).
2. Works out of the box on both `https://<user>.github.io/<repo>/` and `https://<user>.github.io/` (`base: './'`).
3. To attach a custom domain later, add `public/CNAME` containing your domain and configure DNS in GitHub Pages settings—no asset path changes required.

