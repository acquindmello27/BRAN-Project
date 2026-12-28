# Family TV call

Video calls where the iPhone is the camera, the TV is the screen and speaker, and
relatives join by tapping a link on any phone. Nobody installs an app.

    iPhone  --video + sound-->  relatives' phone
    relatives' phone  --video + sound-->  TV
    iPhone  --video-->  TV (small self view)

## Try it at home

Browsers only allow camera access over HTTPS, so a plain `http://192.168…` address
will not work. A free Cloudflare quick tunnel gives you a temporary HTTPS address.
You need [Node 20+](https://nodejs.org) and `cloudflared`:

    cd tv-call
    npm ci
    npm start
    cloudflared tunnel --url http://localhost:3000   # in a second terminal

1. **TV:** open the `https://….trycloudflare.com` address in the TV's browser, choose
   "This is the TV" and press OK. If the TV has no browser, install one from its
   Play Store.
2. **iPhone:** scan the code on the TV, tap Start camera, and allow the camera and
   microphone. Prop the phone sideways by the TV with the back camera facing the room.
3. **iPhone:** tap "Send link to family" and choose WhatsApp.
4. **Relatives:** tap the link, tap Join the call, tap Allow.

## Permanent address

The tunnel address changes each time. For a link that keeps working, host this folder on
any service that runs Node and supports WebSockets: root directory `tv-call`, build
`npm ci`, start `npm start`. The TV remembers its room, so the relatives' link stays
the same unless the TV browser's data is cleared.

## TURN relay (needed for some mobile networks)

Many mobile networks block direct connections between phones. If a call sticks on
"Connecting…", you need a TURN relay. Get one from any TURN provider that issues a
username and password, and set these on the server:

    TURN_URLS=turn:host:80,turns:host:443?transport=tcp
    TURN_USERNAME=…
    TURN_CREDENTIAL=…

These credentials are sent to every browser that joins a room, so use ones you can
revoke and that have a usage cap.

## Echo guard

The iPhone cannot recognise the relatives' voices coming out of the TV as echo, so
their page tells the iPhone when they are talking and it turns its microphone down.
The cost is that both sides cannot be heard clearly at the same moment. The button on
the iPhone switches it off. Lowering the TV volume helps too.

## Good to know

- Phones do not ring. Relatives join by tapping the link.
- One relative's device at a time; a second one takes over from the first.
- Anyone with the link can join, so treat it like a key.
- Keep the iPhone page open and in front. Locking the phone stops the camera.

## Tests

    npm test
    node test/call.e2e.cjs   # full call in three browser pages; needs Playwright
