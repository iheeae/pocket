// QR с кассового чека: сумма, дата и время, признак (покупка или возврат).
// Состав чека браузер получить не может (только через ФНС с авторизацией), поэтому берём то, что в самом QR.
// Пример строки: t=20261207T1830&s=1234.50&fn=7380440700000000&i=12345&fp=1234567890&n=1

export function parseReceipt(text) {
  const raw = String(text || '').trim();
  const q = new URLSearchParams(raw.includes('?') ? raw.slice(raw.indexOf('?') + 1) : raw);
  const t = q.get('t'), sum = q.get('s');
  if (!t || !sum) return null;
  const m = t.match(/^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})/);
  if (!m) return null;
  const amount = Math.round(parseFloat(sum.replace(',', '.')) * 100) / 100;
  if (!(amount > 0)) return null;
  const n = q.get('n') || '1';
  return {
    date: `${m[1]}-${m[2]}-${m[3]}`,
    time: `${m[4]}:${m[5]}`,
    amount,
    refund: n === '2', // возврат прихода — деньги вернулись
    ext: ['fn', 'i', 'fp'].map((k) => (q.get(k) ? `${k}${q.get(k)}` : '')).filter(Boolean).join('-') || undefined,
  };
}

export const canScan = () => 'BarcodeDetector' in window;

let stream = null, timer = null;

export function stop() {
  clearInterval(timer);
  timer = null;
  stream?.getTracks().forEach((t) => t.stop());
  stream = null;
}

async function detector() {
  // eslint-disable-next-line no-undef
  const fm = await BarcodeDetector.getSupportedFormats?.();
  if (fm && !fm.includes('qr_code')) throw new Error('Браузер не читает QR');
  // eslint-disable-next-line no-undef
  return new BarcodeDetector({ formats: ['qr_code'] });
}

// Камера: video — элемент <video>, onCode(text) вызывается один раз при первом распознанном QR.
export async function startCamera(video, onCode) {
  const det = await detector();
  stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: 'environment' } }, audio: false });
  video.srcObject = stream;
  await video.play();
  timer = setInterval(async () => {
    if (!stream || video.readyState < 2) return;
    try {
      const codes = await det.detect(video);
      if (codes[0]?.rawValue) {
        stop();
        onCode(codes[0].rawValue);
      }
    } catch {
      /* кадр не прочитался — пробуем следующий */
    }
  }, 250);
}

// Фото чека из галереи или камеры телефона.
export async function fromImage(file) {
  const det = await detector();
  const img = await createImageBitmap(file);
  const codes = await det.detect(img);
  return codes[0]?.rawValue || null;
}
