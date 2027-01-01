(function (root) {
  'use strict';
  const minuteMs = 60000, pip = .01, halfSpread = .001, eps = 1e-10;

  // Produce immutable snapshots as ticks arrive. Reading a snapshot never uses
  // a later candle, even when the replay is moved backwards or forwards.
  function prepare(warmup, ticks) {
    const events = [], bars = [];
    let bar = null, episode = null, lastTrigger = -Infinity, priorImpulse = false;
    let active = [], status = null;
    const lows = [], highs = []; let lowHead = 0, highHead = 0;
    const start = ticks.length ? Math.floor(ticks[0].t / minuteMs) * minuteMs - 135 * minuteMs : Infinity;
    const snapshot = index => {
      if (index < 0) return;
      events.push({ index, status: status && { ...status }, active: active.map(x => ({ ...x })), episode: episode && { ...episode } });
    };
    function targetBefore(startIndex, signalIndex, side) {
      for (let k = signalIndex - 2; k >= startIndex && k >= 1; k--) {
        const a = bars[k - 1], b = bars[k], c = bars[k + 1], d = bars[k + 2];
        if (d.minute - a.minute !== 3) continue;
        const edge = side === 1 ? b.high : b.low;
        if (side === 1) {
          if (!(edge > Math.max(a.high, c.high, d.high) && d.close <= edge - pip + eps)) continue;
          if (bars.slice(k + 3, signalIndex + 1).some(x => x.high > edge + eps)) continue;
        } else {
          if (!(edge < Math.min(a.low, c.low, d.low) && d.close >= edge + pip - eps)) continue;
          if (bars.slice(k + 3, signalIndex + 1).some(x => x.low < edge - eps)) continue;
        }
        return edge;
      }
      return null;
    }
    function read(tick, index) {
      const mid = (tick.b + tick.a) / 2;
      const minute = Math.floor(tick.t / minuteMs);
      let changed = false;
      if (!bar || minute !== bar.minute) {
        if (bar) {
          bars.push(bar);
          const s = bars.length - 1, consecutive = minute === bar.minute + 1;
          if (!consecutive) { episode = null; active = []; priorImpulse = false; status = null; lows.length = highs.length = 0; lowHead = highHead = 0; changed = true; }
          if (consecutive && episode && s > episode.triggerBar && bars[s].minute * minuteMs < episode.until && episode.signalCount < 2 && s >= 5 && bars[s].minute - bars[s - 5].minute === 5) {
            const sma = bars.slice(s - 4, s + 1).reduce((v, x) => v + x.close, 0) / 5;
            const previousSma = bars.slice(s - 5, s).reduce((v, x) => v + x.close, 0) / 5;
            const side = -episode.direction;
            if ((bars[s].close - sma) * side > 0 && (bars[s - 1].close - previousSma) * side <= 0) {
              const leg = ++episode.signalCount;
              const target = targetBefore(episode.start, s, side);
              const selected = bars.slice(episode.start, s + 1);
              const stop = side === 1 ? Math.min(...selected.map(x => x.low)) : Math.max(...selected.map(x => x.high));
              const entry = mid + side * halfSpread;
              if (target !== null && (target - mid) * side > eps && (mid - side * halfSpread - stop) * side > eps) {
                active.push({ leg, side, stop, target, entry, time: tick.t });
                status = { kind: 'virtual', leg, side, stop, time: tick.t };
              } else status = { kind: 'invalid', leg, side, time: tick.t };
              changed = true;
            }
          }
          if (episode && tick.t >= episode.until) {
            episode = null;
            if (status?.kind === 'impulse') { status = null; changed = true; }
          }
        }
        bar = { minute, open: mid, high: mid, low: mid, close: mid };
      } else {
        bar.high = Math.max(bar.high, mid); bar.low = Math.min(bar.low, mid); bar.close = mid;
      }
      // Detect the first 10-pip move within a rolling five-minute tick window.
      const cutoff = tick.t - 5 * minuteMs;
      while (lowHead < lows.length && lows[lowHead].t < cutoff) lowHead++;
      while (highHead < highs.length && highs[highHead].t < cutoff) highHead++;
      if (lowHead && lowHead * 2 > lows.length) { lows.splice(0, lowHead); lowHead = 0; }
      if (highHead && highHead * 2 > highs.length) { highs.splice(0, highHead); highHead = 0; }
      const up = lowHead < lows.length ? (mid - lows[lowHead].price) / pip : 0;
      const down = highHead < highs.length ? (highs[highHead].price - mid) / pip : 0;
      const impulse = up >= 10 - eps || down >= 10 - eps;
      if (impulse && !priorImpulse && tick.t >= lastTrigger + 120 * minuteMs) {
        const direction = up >= 10 - eps ? 1 : -1;
        const reference = direction === 1 ? lows[lowHead] : highs[highHead];
        let startIndex = bars.findIndex(x => x.minute >= Math.floor(reference.t / minuteMs));
        if (startIndex < 0) startIndex = bars.length;
        lastTrigger = tick.t;
        episode = { start: startIndex, triggerBar: bars.length, until: tick.t + 120 * minuteMs,
          direction, signalCount: 0 };
        status = { kind: 'impulse', direction, move: direction === 1 ? up : -down, time: tick.t };
        changed = true;
      }
      priorImpulse = impulse;
      while (lows.length > lowHead && lows[lows.length - 1].price >= mid) lows.pop();
      while (highs.length > highHead && highs[highs.length - 1].price <= mid) highs.pop();
      lows.push({ t: tick.t, price: mid }); highs.push({ t: tick.t, price: mid });
      const kept = [];
      for (const setup of active) {
        const stopHit = (mid - setup.side * halfSpread - setup.stop) * setup.side <= eps;
        const targetHit = (mid - setup.target) * setup.side > eps;
        if (stopHit || targetHit) {
          status = { kind: stopHit ? 'stop' : 'target', leg: setup.leg, side: setup.side, stop: setup.stop, time: tick.t };
          changed = true;
        } else kept.push(setup);
      }
      active = kept;
      if (changed || index === 0) snapshot(index);
    }
    for (const tick of warmup || []) if (tick.t >= start) read(tick, -1);
    ticks.forEach(read);
    return events;
  }
  function at(events, index) {
    let lo = 0, hi = events.length;
    while (lo < hi) { const m = (lo + hi) >> 1; if (events[m].index <= index) lo = m + 1; else hi = m; }
    return lo ? events[lo - 1] : null;
  }
  root.TickReplayImpulseStops = { prepare, at };
  if (typeof module !== 'undefined') module.exports = root.TickReplayImpulseStops;
})(typeof window === 'undefined' ? globalThis : window);
