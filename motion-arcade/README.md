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
  numbers per picture) are sent, straight from the phone to the TV. See
  [What leaves the phone](#what-leaves-the-phone).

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
   Pick the **Front** or **Back** camera, tap **Start camera** and allow
   camera access.
3. **Lean the phone** against the TV stand with the chosen camera facing the
   room, and step back. The TV shows what the camera sees and tells you if you
   should move.
4. **Choose a game** by holding a hand over its card for a moment:
   **Nova Slice** (swipe your hands through flying gems) or **Comet Dodge**
   (step, lean and squat through gaps in oncoming walls; no jumping). Hold a
   hand over **Games** on a game's first screen to come back.
5. In Nova Slice, **choose a way to play** by holding one hand over a tile:
   **Chill** (fewer gems, no voids, for small children), **Classic**, or
   **Turbo** (far more gems and voids). Each keeps its own best score.
6. **Raise both hands** for a moment to start. Raise them again after a round
   to play again.

| On the TV, waiting for a phone | On the TV, ready to start |
| --- | --- |
| ![The pairing screen with a QR code and a TV code](docs/tv-pair.jpg) | ![The ready screen with how to play and what the camera sees](docs/tv-ready.jpg) |

<p>
  <img src="docs/phone-start.jpg" alt="The phone page before starting: TV code and a Start camera button" width="260" />
  <img src="docs/phone-running.jpg" alt="The phone page while tracking: connected, with a stick figure" width="260" />
</p>

The TV keeps its code and the phone remembers it, so next time you only repeat
steps 1 and 2. Add the phone page to the Home Screen (Share, then Add to Home
Screen) and it opens in Safari with the TV code already filled in.

With nobody in front of the camera and no button pressed for ten minutes, the
game stops holding the TV awake, so the TV's screensaver can do its job.

### Remote buttons

| Button | What it does |
| --- | --- |
| OK | Chooses a game; starts a round; also turns the sound on in browsers that need a button press first |
| Left / Right | Moves between the games, and between Chill, Classic and Turbo |
| Down | Sound on / off |
| Up | Shows tracking details (frame rates, delay) |
| Back | Leaves the round, the results, or the game |

Some TV browsers use the arrows to move an on-screen pointer instead of passing
them to the page. OK still works there, and so do raised hands.

### If it does not connect

The line at the top of the phone screen says what is going on.

| The phone says | What to do |
| --- | --- |
| No TV is showing code … | Open the game on the TV. If the TV shows a different code, scan its QR code again. |
| TV … is not answering | The pairing service knows the TV, but the phone cannot reach it. Check that the TV is on and showing the game, put both on the same Wi-Fi (not a guest network), and turn off any VPN or iCloud Private Relay on the phone. |
| Cannot reach the pairing service | Check the phone's internet connection. If the TV says the same, the public pairing service may be down: see [Your own pairing service](#your-own-pairing-service). |
| Another phone took over | A second phone connected to the same TV. Tap the line to use this phone again. |

After the phone has been locked or used for something else, it finds the TV
again by itself within a few seconds of coming back to the page.

### Getting good tracking

- Light the room from the front or above. A bright window behind you makes you
  a silhouette.
- The TV should say "Perfect. You're in view!" before you start. It needs to
  see your head, both shoulders and room for your raised hands.
- The back camera is the better one, and you cannot see the phone's screen
  while you play anyway. Choose **Back** before starting, or tap the
  **Camera** button at the bottom while it runs: it goes from Front to Back
  and, on phones that have one, to the wide back camera, which fits a small
  room. The choice is remembered.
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
the screensaver away while someone plays, plays sound straight away and passes
every remote button to the game. It is a thin window onto the same web page, so
the game still updates itself from the website.

If the app cannot open the game (no internet, or nothing published at its
address yet) it says so: **OK** tries again and **Up** lets you type another
address. On remotes with a **Menu** button, that button changes the address
from anywhere.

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
npm install        # also downloads the body-tracking models (about 15 MB)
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
| `npm run e2e` | Plays the built site in a headless browser: pairing, a round, lost and quiet connections, real body tracking on a sample photo. Add `-- --steps` to watch each step. Needs [Playwright](https://playwright.dev) (`npm install --no-save playwright && npx playwright install chromium`) |
| `npm run e2e -- --cloud` | A short pairing check through the public pairing service instead of a local one. The GitHub workflow runs it on every push |
| `npm start` | Serves `dist/` together with its own pairing service |
| `node scripts/make-preview.mjs` | Makes `preview/`, a small copy of the TV page that is played with a mouse or a finger, for showing the game where no camera or second device is at hand |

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
- **Staying connected.** The TV tells the phone "still here" every second. A
  phone that stops hearing it (after being locked, say) calls the TV again,
  and both sides re-register with the pairing service when they lose it.

### What leaves the phone

- **To the TV:** the stick-figure points, and once a second a line of status
  (pictures per second, camera name). Nothing else. This link is encrypted.
- **To the site the page came from:** ordinary page downloads, including the
  body-tracking model.
- **To the pairing service** (PeerJS, unless you run your own): the TV code
  and the network addresses the two devices need to find each other.
- **To connection helpers:** as with any WebRTC link, the phone and the TV ask
  a public server what their network address is (Google's, by default) and,
  when no direct path exists, pass the encrypted link through a relay
  (PeerJS's, by default). Set `iceServers` in `public/config.json` to use
  others.
- **Not to Google:** the MediaPipe library normally sends usage statistics
  (counts and timings, no pictures) to Google about once a minute. The phone
  page stops those requests before they leave
  ([`src/cam/quiet.ts`](src/cam/quiet.ts)), and an automated check confirms
  the page contacts nothing but its own site.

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

Checked automatically: the unit tests (tracking maths, game rules, a
simulation of camera noise and network delay), and the browser checks in
`scripts/e2e.mjs` using desktop Chromium, which cover pairing by QR code, a
full round, connections that drop or go quiet, and real body tracking on a
sample photo. The GitHub workflow also compiles the Android TV app and pairs
the two pages through the public pairing service.

On real hardware it has had one short try on a TV with an iPhone. The back
camera choice and picking a way to play by hand have only been run in the
browser checks, which have no back camera and no real hands. Comet Dodge has
never been played by a person in front of a camera: how far a step or a squat
has to go (`LANE_EDGE` and `DUCK_DEPTH` in `src/tv/games/comet-dodge/game.ts`)
is a first guess.

Motion Arcade and Nova Slice are original work and are not affiliated with any
console maker. All artwork and sound are generated by the code in this folder.
