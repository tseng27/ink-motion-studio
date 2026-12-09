// 攝影機＋MediaPipe Hand Landmarker（沿用水墨弦琴 ink-strings 已驗證的載入方式）
// 影像只在瀏覽器裡分析，不錄影、不上傳。
// 第一次使用需要網路下載：程式庫（jsDelivr CDN）約 9 MB、手部模型（Google）約 7.5 MB，之後由瀏覽器快取。
export const VISION = 'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.14';
export const MODEL = 'https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task';

const ERRORS = {
  NotAllowedError: '攝影機權限被拒絕。可以在網址列左邊的鎖頭圖示重新允許；不開攝影機也能用觸控畫圖。',
  NotFoundError: '找不到攝影機。',
  NotReadableError: '攝影機被其他程式占用，請關閉其他使用攝影機的 App 後再試。',
  SecurityError: '必須用 https 網址開啟才能使用攝影機。',
};

export class HandTracker {
  constructor(video, { onHands, onStatus }) {
    this.video = video; this.onHands = onHands; this.onStatus = onStatus;
    this.landmarker = null; this.stream = null; this.running = false; this.numHands = 2;
    this.lastVideoTime = -1; this.fps = 0; this.detectMs = 0; this.loop = this.loop.bind(this);
  }
  async start(numHands = 2) {
    if (this.running) return;
    if (!navigator.mediaDevices?.getUserMedia) { this.onStatus('error', '這個瀏覽器不能使用攝影機。請用 Chrome 並以 https 網址開啟。'); return; }
    try {
      this.onStatus('starting', '要求攝影機權限中…');
      this.stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: 'user', width: { ideal: 640 }, height: { ideal: 480 }, frameRate: { ideal: 30, max: 30 } }, audio: false,
      });
      this.video.srcObject = this.stream; this.video.muted = true; this.video.playsInline = true;
      await this.video.play();
      if (!this.landmarker || this.numHands !== numHands) {
        this.onStatus('starting', '載入手部追蹤模型中（第一次較久）…');
        const { HandLandmarker, FilesetResolver } = await import(VISION + '/vision_bundle.mjs');
        const files = await FilesetResolver.forVisionTasks(VISION + '/wasm');
        const make = delegate => HandLandmarker.createFromOptions(files, {
          baseOptions: { modelAssetPath: MODEL, delegate }, runningMode: 'VIDEO', numHands,
          minHandDetectionConfidence: .6, minHandPresenceConfidence: .6, minTrackingConfidence: .5,
        });
        this.landmarker?.close?.();
        this.landmarker = await make('GPU').catch(() => make('CPU'));
        this.numHands = numHands;
      }
      if (!this.stream) return;                       // 載入期間被按了停止
      this.running = true; this.frames = 0; this.fpsT = performance.now();
      this.onStatus('on', '攝影機使用中');
      requestAnimationFrame(this.loop);
    } catch (err) {
      console.error(err);
      this.stop(false);
      this.onStatus('error', ERRORS[err.name] || '啟動失敗：' + (err.message || err.name) + '（模型需要網路下載，請確認連線）');
    }
  }
  stop(report = true) {
    this.running = false;
    this.stream?.getTracks().forEach(t => t.stop());
    this.stream = null; this.video.srcObject = null;
    if (report) this.onStatus('off', '攝影機已關閉');
  }
  loop(now) {
    if (!this.running) return;
    requestAnimationFrame(this.loop);
    const v = this.video;
    if (v.readyState < 2 || v.currentTime === this.lastVideoTime) return;
    this.lastVideoTime = v.currentTime;
    const t0 = performance.now();
    let res;
    try { res = this.landmarker.detectForVideo(v, now); } catch (e) { console.error(e); return; }
    this.detectMs = this.detectMs * .9 + (performance.now() - t0) * .1;
    this.frames++;
    if (now - this.fpsT > 1000) { this.fps = this.frames * 1000 / (now - this.fpsT); this.frames = 0; this.fpsT = now; }
    // 轉成「鏡像」座標（像照鏡子）：x 0 在畫面左、1 在右
    const hands = (res.landmarks || []).map((lm, i) => ({
      pts: lm.map(p => ({ x: 1 - p.x, y: p.y })),
      label: res.handedness?.[i]?.[0]?.categoryName || res.handednesses?.[i]?.[0]?.categoryName || '',
    }));
    this.onHands(hands, now);
  }
}
