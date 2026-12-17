// 交互控制：快捷键与底部按钮
export class Controls {
  constructor(handlers) {
    this.h = handlers;
    this.buttons = {};
    document.querySelectorAll('#controls button').forEach(btn => {
      this.buttons[btn.dataset.act] = btn;
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        this.trigger(btn.dataset.act);
      });
    });
    window.addEventListener('keydown', (e) => this.onKey(e));
  }

  trigger(act) {
    const h = this.h;
    if (act === 'pause' && h.togglePause) h.togglePause();
    else if (act === 'restart' && h.restart) h.restart();
    else if (act === 'mute' && h.toggleMute) h.toggleMute();
    else if (act === 'camera' && h.nextCamera) h.nextCamera();
    else if (act === 'speed' && h.cycleSpeed) h.cycleSpeed();
    else if (act === 'fullscreen' && h.toggleFullscreen) h.toggleFullscreen();
    else if (act === 'hide' && h.toggleHide) h.toggleHide();
  }

  onKey(e) {
    if (e.repeat) return;
    const k = e.key;
    const h = this.h;
    if (k === ' ' || k === 'Spacebar') {
      e.preventDefault();
      h.togglePause && h.togglePause();
    } else if (k === 'r' || k === 'R') {
      h.restart && h.restart();
    } else if (k === 'f' || k === 'F') {
      h.toggleFullscreen && h.toggleFullscreen();
    } else if (k === 'h' || k === 'H') {
      h.toggleHide && h.toggleHide();
    } else if (k === 'm' || k === 'M') {
      h.toggleMute && h.toggleMute();
    } else if (k === 'c' || k === 'C') {
      h.nextCamera && h.nextCamera();
    } else if (k === 'v' || k === 'V') {
      h.togglePortrait && h.togglePortrait();
    } else if (k === '1' || k === '2' || k === '3') {
      h.setSpeed && h.setSpeed(Number(k));
    } else if (k === 'ArrowLeft') {
      e.preventDefault();
      h.jumpEvent && h.jumpEvent(-1);
    } else if (k === 'ArrowRight') {
      e.preventDefault();
      h.jumpEvent && h.jumpEvent(1);
    }
  }

  // 同步按钮文字与激活态
  setPaused(paused) {
    if (this.buttons.pause) {
      this.buttons.pause.textContent = paused ? 'RESUME' : 'PAUSE';
      this.buttons.pause.classList.toggle('active', paused);
    }
  }

  setMuted(muted) {
    if (this.buttons.mute) {
      this.buttons.mute.textContent = muted ? 'MUTE' : 'SND';
      this.buttons.mute.classList.toggle('active', muted);
    }
  }

  setSpeed(speed) {
    if (this.buttons.speed) {
      this.buttons.speed.textContent = speed + 'X';
      this.buttons.speed.classList.toggle('active', speed !== 1);
    }
  }

  setHide(hidden) {
    if (this.buttons.hide) this.buttons.hide.classList.toggle('active', hidden);
  }
}
