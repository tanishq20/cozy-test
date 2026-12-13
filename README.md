# Cozy Companion — mobile PWA

Version 0.7.0. Deploy the contents of this folder as a static HTTPS site.

## Deploy
- **GitHub Pages:** push this folder's contents to a repository, then enable Pages for the `main` branch / root.
- **Netlify / Cloudflare Pages:** deploy this folder as the site root.
- The deployed URL must be HTTPS for camera, microphone, service workers and PWA installation.

## Pair
1. Load the matching Cozy Watch extension (v0.7.0) in Chrome.
2. In its popup, enter a room secret of at least 12 characters. Use a unique, unguessable phrase; do not reuse a password.
3. Enter the deployed HTTPS URL in the popup and choose **Show QR for my phone**.
4. Scan the QR code. Alternatively open the PWA URL and enter the same room secret.
5. Install from the browser menu (Android Chrome: Install app; iOS Safari: Share → Add to Home Screen).

## Platform limits
- Web video (YouTube / direct media links) can be played in the PWA and synchronized.
- Streaming-service native mobile apps cannot be remotely controlled by a browser PWA. For those, Cozy displays synchronized cues/countdowns.
- Background camera/microphone operation is browser/OS-dependent. Keep the PWA foregrounded for the most reliable call.
- Browser autoplay policies may require a tap before playback or audio starts.

## Privacy and networking
The room data channel uses PBKDF2-derived authentication material, HMAC peer proof, HKDF session keys and AES-GCM authenticated encryption. The bundled PeerJS broker helps peers discover one another; media calls use WebRTC. Direct peer connectivity is not guaranteed on every network.

For restrictive NATs/firewalls, configure TURN in Settings → Advanced. TURN credentials are external infrastructure and should be short-lived where possible. The default public PeerJS service is a convenience dependency, not a production SLA.

## Diagnostics
Settings → Copy diagnostics creates a troubleshooting snapshot. Review it before sharing; never share room secrets, QR codes, TURN credentials, or private connection details.
