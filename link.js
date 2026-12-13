/* CozyLink: the private peer-to-peer link between two people.
 * Shared by the extension (offscreen page) and the phone app.
 * - PeerJS's free broker only introduces the two devices.
 * - Everything on the link is authenticated and encrypted with keys made from your secret phrase,
 *   so even someone who learns the room id (or the broker itself) cannot join, read or change anything. */
const CZ_ENC = new TextEncoder(), CZ_DEC = new TextDecoder();
const czB64 = (u8) => { let s = ''; for (let i = 0; i < u8.length; i += 8192) s += String.fromCharCode.apply(null, u8.subarray(i, i + 8192)); return btoa(s); };
const czUnb64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

class CozyLink {
  constructor(o) {
    this.uid = o.uid || null;
    this.ice = o.ice || CozyLink.ICE;
    this.peerOpts = o.peerOpts || {};
    this.hostIdOverride = o.hostIdOverride || null; // tests only
    this.cb = Object.assign({ status() {}, data() {}, rtt() {}, intruder() {}, moved() {}, error() {} }, o.on || {});
    this.room = this.lastRoom = this.hostId = this.peer = this.conn = this.role = this.timer = this.keys = null;
    this.gen = 0; this.lastRx = 0; this.tries = 0; this.connUid = null;
    this.hbT = setInterval(() => this._heartbeat(), 4000);
  }
  static async derive(phrase) { // slow on purpose: one slow step gives both the room id and the keys, so neither can be guessed cheaply
    const base = await crypto.subtle.importKey('raw', CZ_ENC.encode(phrase), 'PBKDF2', false, ['deriveBits']);
    const all = new Uint8Array(await crypto.subtle.deriveBits({ name: 'PBKDF2', salt: CZ_ENC.encode('cozy-watch-v2'), iterations: 100000, hash: 'SHA-256' }, base, 384));
    const keyBits = all.slice(0, 32);
    return {
      id: 'cw-' + [...all.slice(32, 44)].map((b) => b.toString(16).padStart(2, '0')).join(''),
      hmac: await crypto.subtle.importKey('raw', keyBits, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify']),
      hk: await crypto.subtle.importKey('raw', keyBits, 'HKDF', false, ['deriveKey'])
    };
  }
  get connected() { return !!this._ok(this.conn); }
  _ok(c) { return c && c.open && c._cz && c._cz.ok; }
  _alive() { return this._ok(this.conn) && Date.now() - this.lastRx < CozyLink.STALE; }
  _peer(id) { const o = Object.assign({ debug: 0, config: { iceServers: this.ice } }, this.peerOpts); return id ? new Peer(id, o) : new Peer(o); }

  async start(room, ice, peerOpts) {
    const newIce = Array.isArray(ice) && ice.length ? ice : this.ice;
    const newPeer = peerOpts || this.peerOpts;
    if (room && room === this.room && this.peer && JSON.stringify(newIce) === JSON.stringify(this.ice) && JSON.stringify(newPeer) === JSON.stringify(this.peerOpts)) return;
    this._stop(true); this.ice = newIce; this.peerOpts = newPeer;
    this.room = this.lastRoom = room || null;
    if (!this.room) return;
    const g = this.gen;
    const keys = await CozyLink.derive(this.room);
    if (g !== this.gen) return;
    this.hostId = this.hostIdOverride || keys.id; this.keys = keys;
    this._host(g);
  }
  resume() { return this.start(this.lastRoom); }
  stop() { this._stop(); this.room = null; }
  send(d) { this._sendOn(this.conn, d); }
  _sendOn(c, d) { // encrypt, number and send (in order)
    if (!this._ok(c)) return;
    const z = c._cz;
    z.sendChain = z.sendChain.then(async () => {
      try {
        const body = CZ_ENC.encode(JSON.stringify({ n: ++z.out, d }));
        if (body.length > 262000) return; // Keep application frames bounded in both directions.
        const iv = crypto.getRandomValues(new Uint8Array(12));
        const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, z.key, body));
        const out = new Uint8Array(12 + ct.length); out.set(iv); out.set(ct, 12);
        c.send({ __e: czB64(out) });
      } catch {}
    });
  }

  _stop(quiet) {
    this.gen++; clearTimeout(this.timer);
    const c = this.conn, p = this.peer;
    this.conn = this.peer = this.role = this.connUid = null; this.tries = 0;
    try { c && c.close(); } catch {}
    try { p && p.destroy(); } catch {}
    if (!quiet) this.cb.status(false);
  }
  _restart(g) {
    if (g !== this.gen) return;
    const room = this.room;
    this._stop(); this.room = room;
    this.timer = setTimeout(() => this.room && this._host(this.gen), 2000);
  }
  _stepAside() { this._stop(); this.room = null; this.cb.moved(); } // my other device took over

  _authFail(c, g, why) { // not who they say they are (or an older app): drop them
    const wasUp = this.conn === c && c._cz && c._cz.ok;
    if (this.conn === c) this.conn = null;
    try { c.close(); } catch {}
    if (wasUp) this.cb.status(false);
    this.cb.error('auth'); if (this.role === 'host') this.cb.intruder();
    if (this.role === 'guest' && g === this.gen) this._retryGuest(g);
  }
  async _frame(c, g, d) {
    const z = c._cz;
    if (d.__auth && !z.theirs && typeof d.__auth === 'string' && d.__auth.length < 64) {
      z.theirs = d.__auth;
      const proof = await crypto.subtle.sign('HMAC', this.keys.hmac, CZ_ENC.encode('P|' + z.mine + '|' + z.theirs));
      try { c.send({ __proof: czB64(new Uint8Array(proof)) }); } catch {}
    } else if (d.__proof && z.theirs && !z.ok) {
      let good = false;
      try { good = await crypto.subtle.verify('HMAC', this.keys.hmac, czUnb64(d.__proof), CZ_ENC.encode('P|' + z.theirs + '|' + z.mine)); } catch {}
      if (!good) return this._authFail(c, g, 'proof');
      const salt = CZ_ENC.encode([z.mine, z.theirs].sort().join('|'));
      z.key = await crypto.subtle.deriveKey({ name: 'HKDF', hash: 'SHA-256', salt, info: CZ_ENC.encode('cozy-session') }, this.keys.hk, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
      z.ok = true;
      if (this.conn === c && g === this.gen) { this.tries = 0; this.cb.status(true); }
    } else if (d.__e && z.ok) {
      // Reject oversized envelopes before base64 decoding/decryption. PeerJS data is untrusted.
      if (typeof d.__e !== 'string' || d.__e.length > 350000) return this._authFail(c, g, 'size');
      z.chain = z.chain.then(async () => {
        try {
          const raw = czUnb64(d.__e);
          if (raw.length < 29 || raw.length > 262144) return this._authFail(c, g, 'size');
          const obj = JSON.parse(CZ_DEC.decode(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: raw.subarray(0, 12) }, z.key, raw.subarray(12))));
          if (!obj || !Number.isSafeInteger(obj.n) || obj.n <= z.inn || !obj.d || typeof obj.d !== 'object' || Array.isArray(obj.d)) {
            return this._authFail(c, g, 'replay'); // Reject malformed, repeated, and out-of-order frames.
          }
          z.inn = obj.n;
          if (obj.d.__moved) { this._stop(); this.room = null; return this.cb.moved(); }
          this.cb.data(obj.d);
        } catch { this._authFail(c, g, 'tamper'); }
      });
    }
  }
  _adopt(c, g, helloUid) {
    const opened = () => {
      if (g !== this.gen) return c.close();
      this.conn = c; this.lastRx = Date.now();
      if (helloUid !== undefined) this.connUid = helloUid;
      const mine = czB64(crypto.getRandomValues(new Uint8Array(16)));
      c._cz = { mine, theirs: null, ok: false, key: null, out: 0, inn: 0, chain: Promise.resolve(), sendChain: Promise.resolve() };
      try { c.send({ __hello: this.uid }); c.send({ __auth: mine }); } catch {}
      setTimeout(() => { if (this.conn === c && !c._cz.ok && g === this.gen) this._authFail(c, g, 'timeout'); }, 6000);
    };
    c.on('data', (d) => {
      this.lastRx = Date.now();
      if (!d || typeof d !== 'object') return;
      if (d.__hb) return c.open && c.send({ __pong: d.__hb });
      if (d.__pong) return this.cb.rtt(Date.now() - d.__pong);
      if (d.__hello !== undefined) { this.connUid = d.__hello; return; }
      if (c._cz) this._frame(c, g, d).catch(() => this._authFail(c, g, 'error'));
    });
    c.on('close', () => {
      if (this.conn !== c) return;
      const wasUp = c._cz && c._cz.ok;
      this.conn = null; if (wasUp) this.cb.status(false);
      if (this.role === 'guest') this._retryGuest(g);
    });
    c.on('error', () => {});
    if (c.open) opened(); else c.on('open', opened);
  }
  _incoming(c, g) { // wait for "who are you" before deciding
    let done = false;
    const decide = (uid) => {
      if (done) return; done = true;
      if (g !== this.gen) return c.close();
      if (uid && uid === this.uid) return this._stepAside();                       // my own other device: it takes over
      if (this._alive() && !(uid && uid === this.connUid)) { c.close(); return this.cb.intruder(); } // a stranger while paired
      const old = this.conn; this.conn = null;                                      // free slot, or their newer device replaces their older one
      if (old) { this._sendOn(old, { __moved: 1 }); setTimeout(() => { try { old.close(); } catch {} }, 300); }
      this._adopt(c, g, uid);
    };
    c.on('data', (d) => { if (d && d.__hello !== undefined) decide(d.__hello); });
    setTimeout(() => decide(undefined), 2500);
  }
  _host(g) {
    this.role = 'host';
    const p = (this.peer = this._peer(this.hostId));
    p.on('connection', (c) => (g !== this.gen ? c.close() : this._incoming(c, g)));
    p.on('error', (e) => {
      if (g !== this.gen) return;
      if (e.type === 'unavailable-id') { p.destroy(); this._guest(g); } else { this.cb.error(e.type || 'peer'); this._restart(g); }
    });
    p.on('disconnected', () => { if (g === this.gen && !p.destroyed) p.reconnect(); });
  }
  _guest(g) {
    this.role = 'guest';
    const p = (this.peer = this._peer());
    p.on('open', () => {
      if (g !== this.gen) return;
      this._adopt(p.connect(this.hostId, { reliable: true }), g);
      this.timer = setTimeout(() => g === this.gen && !this.connected && this._retryGuest(g), 8000);
    });
    p.on('error', (e) => { if (g === this.gen) { if (e.type !== 'peer-unavailable') this.cb.error(e.type || 'peer'); this._restart(g); } });
    p.on('disconnected', () => { if (g === this.gen && !p.destroyed) p.reconnect(); });
  }
  _retryGuest(g) { // PeerJS drops a data connection on any short ICE blip: reconnect on the same peer first
    clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      if (g !== this.gen || this.role !== 'guest') return;
      if (++this.tries > 4) return this._restart(g);
      if (this.peer && !this.peer.destroyed && !this.peer.disconnected) {
        this._adopt(this.peer.connect(this.hostId, { reliable: true }), g);
        this.timer = setTimeout(() => g === this.gen && !this.connected && this._retryGuest(g), 8000);
      } else this._restart(g);
    }, 1200);
  }
  _heartbeat() {
    const c = this.conn;
    if (!c || !c.open) return;
    if (this._ok(c) && Date.now() - this.lastRx > CozyLink.STALE) {
      this.conn = null; this.cb.status(false);
      try { c.close(); } catch {}
      if (this.role === 'guest') this._retryGuest(this.gen);
      return;
    }
    try { c.send({ __hb: Date.now() }); } catch {}
  }
}
CozyLink.STALE = 14000;
CozyLink.ICE = [
  { urls: 'stun:stun.l.google.com:19302' },
  { urls: ['turn:eu-0.turn.peerjs.com:3478', 'turn:us-0.turn.peerjs.com:3478'], username: 'peerjs', credential: 'peerjsp' }
];
if (typeof self !== 'undefined') self.CozyLink = CozyLink;
