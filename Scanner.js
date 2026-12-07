// Pemindai kamera untuk QR/barcode kartu nasabah. Butuh HTTPS atau localhost.
// Memakai BarcodeDetector bawaan browser; jika tidak ada, memuat jsQR (hanya QR) dari CDN.
import { openModal, closeModal, toast } from './utils.js';

const JSQR_URL = 'https://cdn.jsdelivr.net/npm/jsqr@1.4.0/dist/jsQR.js';
const loadJsQR = () => new Promise((resolve) => {
  if (window.jsQR) return resolve(true);
  const s = document.createElement('script'); s.src = JSQR_URL;
  s.onload = () => resolve(true); s.onerror = () => resolve(false); document.head.appendChild(s);
});

export async function openScanner(onCode) {
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
    return toast('Kamera tidak tersedia di sini (butuh HTTPS). Ketik kodenya secara manual.', 'error', 7000);
  }
  const m = openModal({
    title: 'Pindai QR nasabah',
    body: '<video id="sc-v" playsinline muted style="width:100%;border-radius:16px;background:#000"></video><p id="sc-msg">Arahkan kamera ke QR di menu "Kartu Saya" milik warga.</p>',
    footer: '<button class="btn btn-ghost" data-modal-close>Batal</button>'
  });
  const video = m.querySelector('#sc-v'); const msg = m.querySelector('#sc-msg');
  let stream;
  try { stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: 'environment' } }, audio: false }); }
  catch (_) { msg.textContent = 'Izin kamera ditolak atau kamera tidak ditemukan. Ketik kodenya secara manual.'; return; }
  const stop = () => stream.getTracks().forEach((t) => t.stop());
  video.srcObject = stream; await video.play().catch(() => {});

  let detector = null;
  if ('BarcodeDetector' in window) { try { detector = new window.BarcodeDetector({ formats: ['qr_code', 'code_128', 'code_39', 'ean_13'] }); } catch (_) { detector = null; } }
  if (!detector && !(await loadJsQR())) { stop(); msg.textContent = 'Pemindai gagal dimuat (cek internet). Ketik kodenya secara manual.'; return; }

  const canvas = document.createElement('canvas'); const ctx = canvas.getContext('2d', { willReadFrequently: true });
  let done = false;
  const tick = async () => {
    if (done) return;
    if (!video.isConnected) { stop(); return; } // modal ditutup: matikan kamera
    try {
      let value = null;
      if (video.readyState >= 2) {
        if (detector) { const r = await detector.detect(video); value = r[0] && r[0].rawValue; }
        else {
          canvas.width = video.videoWidth; canvas.height = video.videoHeight; ctx.drawImage(video, 0, 0);
          const img = ctx.getImageData(0, 0, canvas.width, canvas.height);
          const q = window.jsQR(img.data, img.width, img.height); value = q && q.data;
        }
      }
      if (value) { done = true; stop(); closeModal(); onCode(String(value).trim()); return; }
    } catch (_) { /* frame gagal dibaca, coba lagi */ }
    setTimeout(tick, 250);
  };
  tick();
}
