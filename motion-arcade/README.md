# Motion Arcade

Motion games on your TV, with your phone as the camera. No controller: you play
by moving.

- The **TV** shows the game. It is a web page, so it runs in a browser on an
  Android TV / Google TV (such as a TCL), or in the small Android TV app in
  [`android-tv/`](android-tv).
- The **iPhone** is the camera. It opens a second web page in Safari, finds your
  body in the camera picture, and sends the positions of your joints to the TV
  about 30 times a second.
- **Video never leaves the phone.** Only stick-figure points (33 pairs of
  numbers per picture) are sent, straight from the phone to the TV.

The first game is **Nova Slice**: star gems fly up through the sky and you
swipe your hands through them. Slice the golden star for six seconds of double
points, and keep your hands away from the dark voids. A round lasts one minute.

![Nova Slice on a TV: the player's outline, two glowing hand trails, and a gem being sliced](docs/tv-play.jpg)

## What you need

- An Android TV or Google TV with a web browser app. On TCL sets that is
  usually **BrowseHere**, free in the Play Store on the TV.
- An iPhone (iOS 16.4 or newer is best) on the same Wi-Fi as the TV.
- About 2–3 m (7–10 ft) of clear floor in front of the TV.
- The game hosted on an **https** address. iPhones only allow camera access on
  https pages. See [Put it online](#put-it-online).

## Play

1. **On the TV**, open the game's address in the browser. A QR code and a
   five-letter TV code appear.
2. **On the iPhone**, scan the QR code with the Camera app and open the link.
   Tap **Start camera** and allow camera access.
3. **Lean the phone** against the TV stand, screen facing the room, and step
   back. The TV shows what the camera sees and tells you if you should move.
4. **Raise both hands** for a moment to start. Raise them again after a round
   to play again.

| On the TV, waiting for a phone | On the TV, ready to start |
| --- | --- |
| ![The pairing screen with a QR code and a TV code](docs/tv-pair.jpg) | ![The ready screen with how to play and what the camera sees](docs/tv-ready.jpg) |

<p>
  <img src="docs/phone-start.jpg" alt="The phone page before starting: TV code and a Start camera button" width="260" />
  <img src="docs/phone-running.jpg" alt="The phone page while tracking: connected, with a stick figure" width="260" />
</p>

The phone keeps its link to the TV, so next time you only repeat steps 1 and 2.
Add the phone page to the Home Screen (Share, then Add to Home Screen) and it
opens with the TV code already filled in.

### Remote buttons

| Button | What it does |
| --- | --- |
| OK | Starts a round; also turns the sound on in browsers that need a button press first |
| Down | Sound on / off |
| Up | Shows tracking details (frame rates, delay) |
| Back | Leaves the round |

Some TV browsers use the arrows to move an on-screen pointer instead of passing
them to the page. OK still works there, and so do raised hands.

### Getting good tracking

- Light the room from the front or above. A bright window behind you makes you
  a silhouette.
- The TV should say "Perfect. You're in view!" before you start. It needs to
  see your head, both shoulders and room for your raised hands.
- Short on space? Tap **Switch camera** on the phone until it uses the back
  ultra-wide camera, and turn the phone around.
- If the phone locks itself, plug it in and tap the screen once in a while, or
  set Auto-Lock to Never while you play.
- If hands lag behind you on screen, turn off the TV's motion smoothing
  (picture settings), which delays everything the TV shows.
- The small label at the top right of the phone screen shows how many pictures
  a second it tracks; 25 or more feels best. The phone tries its graphics chip
  first and switches to its processor by itself if that turns out faster. Tap
  the label to switch by hand; the choice is remembered.

## Put it online

The folder builds into plain static files, so any https host works. With GitHub
Pages:

1. In the repository on GitHub, open **Settings**, then **Pages**, and set
   **Source** to **GitHub Actions**.
2. Get this folder onto the `master` branch (or run the *Publish Motion Arcade*
   workflow by hand from the Actions tab).
3. A few minutes later the game is at
   `https://acquindmello27.github.io/BRAN-Project/`. Open that on the TV.

The workflow is [`.github/workflows/motion-arcade-pages.yml`](../.github/workflows/motion-arcade-pages.yml).

Pairing uses the free public [PeerJS](https://peerjs.com) service to introduce
the phone and the TV to each other. If it is ever unavailable, run your own:
see [Your own pairing service](#your-own-pairing-service).

## The Android TV app

A browser works, but the app in [`android-tv/`](android-tv) feels more like a
console. It puts an icon on the TV's home screen, fills the whole screen, keeps
the screensaver away, plays sound straight away and passes every remote button
to the game. It is a thin window onto the same web page, so the game still
updates itself from the website.

The publishing workflow builds it and puts it on the site at
`tv/motion-arcade-tv.apk`. To install it on the TV:

1. Install **Downloader by AFTVnews** from the Play Store on the TV.
2. Open it, allow it to install apps when the TV asks (Settings, Apps,
   Security & restrictions, Install unknown apps), and enter
   `https://acquindmello27.github.io/BRAN-Project/tv/motion-arcade-tv.apk`.
3. Install, then start **Motion Arcade** from the TV's app list.

To build it yourself you need a JDK (17 or newer) and the Android SDK:

```sh
cd android-tv
./gradlew assembleDebug -PstartUrl=https://your-address.example/
```

The app is at `app/build/outputs/apk/debug/app-debug.apk`. Builds made on
different machines are signed differently, so remove an older copy from the TV
before installing a newer one.

## On your computer

You need [Node.js](https://nodejs.org) 20 or newer.

```sh
npm install        # also downloads the body-tracking model (about 30 MB)
npm run dev        # then open the address it prints
```

- `http://localhost:5173/` is the TV page.
- `http://localhost:5173/cam.html` is the phone page. On the same computer it
  can use your webcam.
- Add `?input=pointer` to the TV address to play with a mouse or touch screen,
  or `?input=bot` to watch a robot play.
- Add `?fake=1` to the phone address for a pretend player that needs no camera.

| Command | What it does |
| --- | --- |
| `npm run build` | Type-checks and builds the site into `dist/` |
| `npm test` | Unit tests: tracking maths, game rules, the message format |
| `npm run e2e` | Plays the built site in a headless browser: pairing, a round, real body tracking on a sample photo. Needs [Playwright](https://playwright.dev) (`npm install --no-save playwright && npx playwright install chromium`) |
| `npm start` | Serves `dist/` together with its own pairing service |

More address options, for tuning:

| Page | Option | Meaning |
| --- | --- | --- |
| TV | `room=ABC23` | Use this TV code |
| TV | `debug=1` | Show tracking details |
| TV | `rs=0.5` | Draw at half resolution (slow TVs lower this by themselves) |
| TV | `predict=60` | Milliseconds of hand-motion prediction (default 40) |
| Phone | `model=full` | A more accurate, slower tracking model |
| Phone | `delegate=cpu` or `gpu` | Where the tracking model runs |
| Phone | `res=720` | Camera picture height (default 480) |

## Your own pairing service

`npm run build && npm start` serves the game and a pairing service from one
Node.js process (port 8080, or `PORT`). The TV can open it by its network
address. The phone still needs https for its camera, so put the server behind
an https address (a tunnel or a host that provides one) and set `PUBLIC_URL` to
it; the QR code then sends phones there.

A static host can point at a pairing service elsewhere through
[`public/config.json`](public/config.json):

```json
{ "signaling": { "host": "pairing.example.com", "port": 443, "path": "/peerjs", "secure": true } }
```

## How it works

```
iPhone (Safari)                                TV (browser or app)
camera → body tracking → 33 points ──WebRTC──→ smoothing → hands → game → screen
              └──── pairing service: only used to find each other ────┘
```

- **Body tracking** is Google's MediaPipe Pose Landmarker, running on the phone.
- **The link** is a WebRTC data channel set up with PeerJS. On the same Wi-Fi
  it goes directly from phone to TV. Each pose is a 185-byte message.
- **On the TV**, positions are measured in shoulder-widths from the middle of
  your shoulders, so the game plays the same for a child or an adult, near or
  far. Hands are smoothed while still, left alone while fast, and predicted a
  few hundredths of a second ahead to hide camera and network delay.
- A phone lying on its side with rotation lock on sends a sideways picture.
  The phone page notices and turns the points upright.

```
src/shared/   room codes, the message format, the phone-TV link
src/cam/      the phone page: camera, body tracking, sending
src/tv/       the TV page: tracking → hands, sound, the screens
src/tv/games/nova-slice/   the game: rules, artwork, drawing
server/       optional server with its own pairing service
android-tv/   the Android TV app
tests/        unit tests          scripts/e2e.mjs   browser checks
```

A game is a rules class that is given two hands (position and speed, in screen
pixels) every frame, plus a draw function. `src/tv/games/nova-slice/game.ts` is
the one to copy for a second game.

## Status

Checked automatically: the unit tests, and the browser checks in
`scripts/e2e.mjs` using desktop Chromium, including real body tracking on a
sample photo. The Android TV app and behaviour on a particular TV or iPhone
model are best confirmed on the devices themselves.

Motion Arcade and Nova Slice are original work and are not affiliated with any
console maker. All artwork and sound are generated by the code in this folder.
