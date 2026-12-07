  // Pemindai QR kamera belakang: BarcodeDetector bawaan browser, fallback html5-qrcode (CDN), plus input kode manual.
import { $, openModal, closeModal, toast } from './utils.js';

const H5_SRC = 'https://cdn.jsdelivr.net/npm/html5-qrcode@2.3.8/html5-qrcode.min.js';

// Isi QR bisa "NSB-AB12" atau "ECOVERSE:NSB-AB12"
export const parseQRPayload = (raw) => String(raw || '').trim().replace(/^ECOVERSE:/i, '').toUpperCase();

function chime() {
  try {
    const a = new (window.AudioContext || window.webkitAudioContext)();
    const o = a.createOscillator(); const g = a.createGain();
    o.connect(g); g.connect(a.destination); o.frequency.value = 880;
    g.gain.setValueAtTime(0.15, a.currentTime);
    g.gain.exponentialRampToValueAtTime(0.001, a.currentTime + 0.25);
    o.start(); o.stop(a.currentTime + 0.26);
  } catch (_) { /* audio tidak wajib */ }
}

function loadScript(src) {
  return new Promise((resolve, reject) => {
    if (window.Html5Qrcode) return resolve();
    const s = document.createElement('script');
    s.src = src; s.onload = resolve; s.onerror = () => reject(new Error('Pemindai cadangan gagal dimuat'));
    document.head.appendChild(s);
  });
}

export async function openQRScanner(onScanSuccess) {
  let stop = () => {}; let done = false;
  openModal({
    title: '📷 Scan QR Warga',
    body: `<div><video id="qr-video" playsinline muted style="width:100%;border-radius:14px;background:#000;min-height:200px"></video><div id="qr-reader"></div></div>
      <p class="field-hint" id="qr-msg">Arahkan kamera ke kartu QR warga.</p>
      <label class="field"><span>Atau ketik kode warga</span>
        <div class="form-row"><input id="qr-manual" placeholder="NSB-XXXX" autocomplete="off"><button type="button" class="btn btn-secondary" id="qr-ok">Pakai kode</button></div></label>`,
    footer: '<button class="btn btn-ghost" data-modal-close>Batal</button>'
  });
  const container = $('#modal-container');
  const msg = (t) => { const m = $('#qr-msg'); if (m) m.textContent = t; };
  const mo = new MutationObserver(() => { if (container.hidden) { stop(); mo.disconnect(); } });
  mo.observe(container, { attributes: true, attributeFilter: ['hidden'] });

  const finish = (raw) => {
    const code = parseQRPayload(raw);
    if (done || !code) return;
    done = true; stop(); chime(); closeModal();
    toast(`Kode terbaca: ${code}`, 'success', 2500);
    onScanSuccess(code);
  };
  $('#qr-ok').addEventListener('click', () => { const v = $('#qr-manual').value; if (!parseQRPayload(v)) return toast('Ketik kode warga dulu.', 'error'); finish(v); });
  $('#qr-manual').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); $('#qr-ok').click(); } });

  try {
    if ('BarcodeDetector' in window) {
      const det = new BarcodeDetector({ formats: ['qr_code'] });
      const stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } });
      if (container.hidden) { stream.getTracks().forEach((t) => t.stop()); return; }
      const v = $('#qr-video'); v.srcObject = stream; await v.play(); $('#qr-reader').remove();
      let raf = 0;
      stop = () => { cancelAnimationFrame(raf); stream.getTracks().forEach((t) => t.stop()); };
      const tick = async () => {
        if (done || container.hidden) return;
        try { const r = await det.detect(v); if (r[0]) return finish(r[0].rawValue); } catch (_) { /* frame gagal, coba lagi */ }
        raf = requestAnimationFrame(tick);
      };
      tick();
    } else {
      await loadScript(H5_SRC);
      if (container.hidden) return;
      $('#qr-video').remove();
      const q = new window.Html5Qrcode('qr-reader');
      await q.start({ facingMode: 'environment' }, { fps: 10, qrbox: 220 }, (text) => finish(text));
      stop = () => { q.stop().then(() => q.clear()).catch(() => {}); };
    }
  } catch (e) {
    msg(`Kamera tidak bisa dibuka (${e.message || 'izin ditolak'}). Ketik kode secara manual di bawah.`);
  }
}
