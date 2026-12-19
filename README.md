# Nav Cam (ellonavi)

A phone web page with a 3D map that follows you on the whole screen, guides you to a destination, can show the camera beside the map, and records what is on screen into one video.

**Live at https://ellonavi.evccmalaysia.com** (open it on the phone).

## What it does

- **Map, full screen**: satellite picture, road names, 3D buildings, tilt and rotate. A small blue dot shows where you are, a thin blue line shows where you have been, and your speed is shown in km/h.
- **Direction up / North up**: in Direction up the map turns so the road ahead is on top and you sit low on the map, like a navigation screen. Dragging the map lets you look around.
- **View** (top left, beside Where to?): each tap changes how steeply the 3D map is seen: 3D, 3D far (low, looking further ahead), Flat (straight down) and 3D near. The choice is remembered. Two fingers dragged up or down on the map still tilt it freely.
- **My location** (the small round dot in the lower right corner): brings the map back to where you are. It glows blue while the map is following you and goes grey when the map has been moved away.
- **Where to?**: type a place, street or address (or a position as two numbers) and pick from the list. Recent places are remembered on the phone.
- **Guidance**:
  - a banner at the top with the distance to the next turn, the instruction, the distance and time left, and the **time of arrival**;
  - on the map, a see-through blue band along the route, a white arrow on the road at the next turn and one tidy row of glowing chevrons lying on the road that leaves the turn (same size, evenly spaced);
  - **turn arrows**: during the reminder a slim strip of chevrons runs along the very top of the screen, streaming the way to turn, with the board under it; both are slim and see-through so they do not block the view;
  - **early reminder**: about 25 seconds of driving before a turn (never less than 250 m, never more than 800 m) the banner turns blue, flashes once and shows chevrons running the way to go;
  - leaving the route works out a new one by itself; arriving says so.
- **Camera** (optional, off to begin with): the Camera button carves out the top of the screen (the left side when the phone is turned) for the camera picture, with the blue band laid on the road ahead (no arrows stand over the road itself; the turn arrows run along the very top of the screen). **Lane tracking** (while the lines are followed the band is drawn from the lines themselves, nothing is drawn outside them, and at a turn the band ends at the turn instead of bending across the lines)**:** several times a second the app looks for the painted lines of the car's own lane in the camera picture, and while it sees them the band is laid exactly between the two lines and follows them as the car moves (the band's edges turn brighter). It is careful about what it takes for a line: every piece of paint must itself point along the line, each of the two lines must show paint at two places (or be one long unbroken line), both must be about equally wide, and the lane must be a believable width with the car inside it. Signs, posts, writing and single bright stripes do not pass. Every second it searches the whole picture afresh, and if that disagrees with what it is following it lets go and starts again. Where no lines can be seen (no paint, dark, heavy traffic) the band starts under the car and runs parallel to the road from GPS and the map, and white arrows lying on the road inside the band glide forward along it. If it sits off to one side or too high because of how the phone is held, **drag the camera picture** to line it up (remembered; a double tap puts it back). It starts with the back camera (the one that looks at the road); **Flip camera** switches to the selfie camera. The phone is only asked for the camera when it is turned on.
- **Record** (lower left): films what is on screen into one MP4, 720 x 1280: the map, and the camera part when the camera is on, with the guidance, the date, time, speed and position on it. It stops by itself after 10 minutes. When it stops the video is saved by itself and a short notice says so; nothing has to be answered. Android and computers: into the Downloads folder. iPhone with Safari: into Files, in Downloads (the phone itself may ask to allow the download), and the notice has a **Save to Photos** button, because a web page cannot put a video into Photos on its own. Other iPhone browsers open the share sheet (Save Video).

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
| `public/lane.js` | Finds the painted lines of the car's own lane in the camera picture. |
| `tools/test.mjs` | Full test in a hidden Chrome with a pretend camera and a pretend drive. |
| `tools/lane-check.js` | Check of the lane finder alone on thousands of drawn roads, without a browser. |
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

After any change to `public/lane.js`, also run the lane finder's own check, with two or three different numbers (each is another set of roads):

```powershell
node tools\lane-check.js 1
```

Both must pass before publishing.

## Limits

- Works only while the page is on screen. A browser stops the camera and recording when the phone is locked or another app is in front.
- The band over the camera picture is placed from GPS and the phone's tilt sensor, assuming the phone looks straight ahead from a car dashboard. It is a guide, not an exact fit to the lane.
- Lane tracking has only been checked on drawn roads, not yet on a real one. It fits straight lines, so on a bend the far end of the band can leave the lane. Standing still it may not pick the lines up until the car moves (it wants to see two dashes). Bright things lying right across a lane line (painted arrows, reflections on the windscreen) can still mislead it for a moment.
- No spoken directions, no traffic information, and no sound in the recording. The arrival time assumes a clear road.
- Directions are a guide only: follow the road signs and the traffic.
