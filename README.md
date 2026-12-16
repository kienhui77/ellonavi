# Nav Cam (ellonavi)

A phone web page that shows the camera and a map that follows you on one screen, guides you to a destination, and records both into one video.

**Live at https://ellonavi.evccmalaysia.com** (open it on the phone).

## What it does

- **Map**: satellite picture, road names, 3D buildings, tilt and rotate. A blue arrow shows where you are, a thin blue line shows where you have been, and your speed is shown in km/h.
- **Direction up / North up**: in Direction up the map turns so the road ahead is on top and you sit low on the map, like a navigation screen. Dragging the map lets you look around; **Back to me** returns.
- **Where to?**: type a place, street or address (or a position as two numbers) and pick from the list. Recent places are remembered on the phone.
- **Guidance**:
  - on the map, a bright blue band along the route and a white arrow across the next turn;
  - over the camera picture, the same blue band laid on the road ahead, a row of chevrons at the next turn pointing the way, and a banner with the distance and the instruction;
  - leaving the route works out a new one by itself; arriving says so.
- **Camera**: starts with the back camera (the one that looks at the road). **Flip camera** switches to the selfie camera.
- **Record**: films the camera half (with the guidance drawn on it) and the map half into one MP4, 720 x 1280, with the date, time, speed and position written on it. It stops by itself after 10 minutes. iPhone saves through the share sheet (Save Video); Android and computers download it.

## What leaves the phone

- The video never leaves the phone.
- Map pictures are downloaded from Esri and OpenFreeMap.
- When you search, the words you type and your rough position go to Photon (photon.komoot.io), a free place search built on OpenStreetMap.
- When you ask for a route, your position and the destination go to the free OpenStreetMap routing server (routing.openstreetmap.de).

Both services are free and shared, meant for light personal use.

## Where things are

| File | What it does |
|---|---|
| `server.js` | A tiny server that only hands out the files in `public/`. Node.js, no dependencies. Port 3300, or the `PORT` the host sets. |
| `public/index.html` | The page: map, GPS, camera and recording. |
| `public/nav.js` | Navigation: destination search, route, and the guidance drawn on the map and over the camera. |
| `tools/test.mjs` | Full test in a hidden Chrome with a pretend camera and a pretend drive. |
| `tools/push-github.ps1` | Sends the files to GitHub. |

## Run it on a PC

```powershell
node server.js
```

Then open http://localhost:3300

A phone only allows the camera and GPS on a secure (https) address, so on a phone use the live address above. `localhost` on the PC is the one exception.

## Publishing

The live site is a Hostinger web app connected to the GitHub repository `kienhui77/ellonavi` (branch `main`). Every push to GitHub is put live by Hostinger by itself, usually within a minute or two:

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File tools\push-github.ps1 "what changed"
```

## Test

```powershell
node tools\test.mjs <folder for screenshots and the test video>
```

That tests the copy running on the PC. To test the live site instead, set `NAVCAM_URL=https://ellonavi.evccmalaysia.com/` first.

## Limits

- Works only while the page is on screen. A browser stops the camera and recording when the phone is locked or another app is in front.
- The band over the camera picture is placed from GPS and the phone's tilt sensor, assuming the phone looks straight ahead from a car dashboard. It is a guide, not an exact fit to the lane.
- No spoken directions, no traffic information, and no sound in the recording.
- Directions are a guide only: follow the road signs and the traffic.
