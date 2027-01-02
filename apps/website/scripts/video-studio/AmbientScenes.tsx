import React, { useEffect, useRef } from 'react';

/** Sunlit frosted-glass concentric precision teal rings opener (promo S1). */
export const AmbientOpen: React.FC<{ t: number }> = ({ t }) => {
  const ref = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const c = ref.current;
    if (!c) return;
    const ctx = c.getContext('2d');
    if (!ctx) return;
    const W = 1280;
    const H = 720;

    // Warm sunlit airy clinical-tech gradient
    const bg = ctx.createLinearGradient(0, 0, W, H);
    bg.addColorStop(0, '#042f2e');
    bg.addColorStop(0.45, '#0f4c49');
    bg.addColorStop(1, '#115e59');
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, W, H);

    // Soft sunlit volumetric glow
    const glow = ctx.createRadialGradient(W * 0.72 + Math.sin(t * 0.6) * 26, H * 0.24, 30, W * 0.72, H * 0.24, 620);
    glow.addColorStop(0, 'rgba(153, 246, 228, 0.42)');
    glow.addColorStop(0.45, 'rgba(45, 212, 191, 0.16)');
    glow.addColorStop(1, 'rgba(4, 47, 46, 0)');
    ctx.fillStyle = glow;
    ctx.fillRect(0, 0, W, H);

    const glow2 = ctx.createRadialGradient(W * 0.24, H * 0.78, 20, W * 0.24, H * 0.78, 520);
    glow2.addColorStop(0, 'rgba(56, 189, 248, 0.22)');
    glow2.addColorStop(1, 'rgba(4, 47, 46, 0)');
    ctx.fillStyle = glow2;
    ctx.fillRect(0, 0, W, H);

    // Frosted subtle architectural grid lines
    ctx.strokeStyle = 'rgba(153, 246, 228, 0.06)';
    ctx.lineWidth = 1;
    for (let x = 0; x < W; x += 64) {
      ctx.beginPath();
      ctx.moveTo(x + (t * 8) % 64, 0);
      ctx.lineTo(x + (t * 8) % 64, H);
      ctx.stroke();
    }
    for (let y = 0; y < H; y += 64) {
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(W, y);
      ctx.stroke();
    }

    // Three concentric brushed-silver / soft-teal floating rings
    const cx = W * 0.5;
    const cy = H * 0.42;
    const zoom = 1 + t * 0.026;
    const rings = [
      { r: 235, w: 18, color: 'rgba(204, 251, 241, 0.24)', rot: t * 0.25 },
      { r: 175, w: 13, color: 'rgba(94, 234, 212, 0.34)', rot: -t * 0.38 },
      { r: 120, w: 9, color: 'rgba(255, 255, 255, 0.36)', rot: t * 0.52 },
    ];
    rings.forEach((rg, i) => {
      ctx.save();
      ctx.translate(cx, cy);
      ctx.scale(zoom, zoom * (0.94 + i * 0.02));
      ctx.rotate(rg.rot);
      ctx.beginPath();
      ctx.arc(0, 0, rg.r, 0, Math.PI * 2);
      ctx.strokeStyle = rg.color;
      ctx.lineWidth = rg.w;
      ctx.stroke();

      // Bright specular arc highlight
      ctx.beginPath();
      ctx.arc(0, 0, rg.r, -0.45, 0.9);
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.55)';
      ctx.lineWidth = 3;
      ctx.stroke();
      ctx.restore();
    });

    // Subtle floating luminous particles
    for (let i = 0; i < 34; i++) {
      const px = ((i * 197 + t * (16 + (i % 5) * 6)) % (W + 80)) - 40;
      const py = ((i * 131 + Math.sin(t * 0.9 + i) * 32) % H + H) % H;
      const rad = 1.5 + (i % 4) * 1.1;
      const alpha = 0.22 + 0.3 * Math.abs(Math.sin(t * 1.2 + i * 0.7));
      ctx.fillStyle = `rgba(153, 246, 228, ${alpha.toFixed(3)})`;
      ctx.beginPath();
      ctx.arc(px, py, rad, 0, Math.PI * 2);
      ctx.fill();
    }

    // Bottom subtle scrim for ultra-crisp text legibility
    const scrim = ctx.createLinearGradient(0, 360, 0, H);
    scrim.addColorStop(0, 'rgba(4,47,46,0)');
    scrim.addColorStop(1, 'rgba(4,47,46,0.65)');
    ctx.fillStyle = scrim;
    ctx.fillRect(0, 360, W, H - 360);
  }, [t]);

  const rise = Math.min(1, t / 0.7);
  const ease = 1 - Math.pow(1 - rise, 3);

  return (
    <div className="ambient-root">
      <canvas ref={ref} width={1280} height={720} className="ambient-canvas" />
      <div
        className="ambient-overlay"
        style={{
          justifyContent: 'flex-end',
          paddingBottom: 92,
          opacity: ease,
          transform: `translateY(${(1 - ease) * 26}px)`,
        }}
      >
        <div
          style={{
            background: 'rgba(13, 148, 136, 0.94)',
            border: '1px solid rgba(153, 246, 228, 0.65)',
            color: '#fff',
            fontSize: 20,
            fontWeight: 700,
            padding: '7px 22px',
            borderRadius: 999,
            marginBottom: 18,
            boxShadow: '0 10px 28px rgba(13, 148, 136, 0.4)',
          }}
        >
          PerioChart 2.0
        </div>
        <div
          style={{
            fontSize: 56,
            fontWeight: 800,
            color: '#fff',
            letterSpacing: '-0.02em',
            textShadow: '0 6px 24px rgba(0,0,0,0.34)',
            marginBottom: 14,
          }}
        >
          牙周检查，录得快、看得清
        </div>
        <div
          style={{
            fontSize: 22,
            color: '#ccfbf1',
            fontWeight: 500,
          }}
        >
          记录与统计工具 · 非医疗器械 · 画面均为虚拟脱敏示例
        </div>
      </div>
    </div>
  );
};

/** Symmetrical deep-teal glowing ring portal outro (promo S6). */
export const AmbientClose: React.FC<{ t: number }> = ({ t }) => {
  const ref = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const c = ref.current;
    if (!c) return;
    const ctx = c.getContext('2d');
    if (!ctx) return;
    const W = 1280;
    const H = 720;

    const bg = ctx.createRadialGradient(W / 2, H / 2 - 20, 40, W / 2, H / 2, 760);
    bg.addColorStop(0, '#0f5c57');
    bg.addColorStop(0.5, '#042f2e');
    bg.addColorStop(1, '#021d1c');
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, W, H);

    // Portal concentric glowing arcs
    const cx = W / 2;
    const cy = H / 2 - 30;
    for (let i = 0; i < 6; i++) {
      const r = 130 + i * 74 + ((t * 28) % 74);
      const a = Math.max(0, 0.38 - (r - 130) / 1300);
      ctx.beginPath();
      ctx.arc(cx, cy, r, 0, Math.PI * 2);
      ctx.strokeStyle = `rgba(45, 212, 191, ${a.toFixed(3)})`;
      ctx.lineWidth = i % 2 === 0 ? 2.5 : 1.2;
      ctx.stroke();
    }

    // Sweeping turquoise light arcs
    for (let k = 0; k < 2; k++) {
      ctx.save();
      ctx.translate(cx, cy);
      ctx.rotate(t * (k === 0 ? 0.55 : -0.42) + k * Math.PI);
      ctx.beginPath();
      ctx.arc(0, 0, 210 + k * 42, -0.5, 0.65);
      ctx.strokeStyle = 'rgba(153, 246, 228, 0.62)';
      ctx.lineWidth = 4;
      ctx.lineCap = 'round';
      ctx.stroke();
      ctx.restore();
    }

    // Drifting light sparks
    for (let i = 0; i < 42; i++) {
      const ang = i * 2.3999 + t * 0.14;
      const dist = 120 + ((i * 23 + t * 22) % 440);
      const px = cx + Math.cos(ang) * dist * 1.15;
      const py = cy + Math.sin(ang) * dist * 0.85;
      const rad = 1.4 + (i % 3) * 1.1;
      ctx.fillStyle = `rgba(94, 234, 212, ${(0.25 + 0.4 * Math.sin(t * 2 + i)).toFixed(3)})`;
      ctx.beginPath();
      ctx.arc(px, py, rad, 0, Math.PI * 2);
      ctx.fill();
    }
  }, [t]);

  const fade = Math.min(1, t / 0.55);

  return (
    <div className="ambient-root">
      <canvas ref={ref} width={1280} height={720} className="ambient-canvas" />
      <div className="ambient-overlay" style={{ opacity: fade, paddingBottom: 38 }}>
        <img
          src="/logo.svg"
          alt=""
          width={92}
          height={92}
          style={{
            display: 'block',
            marginBottom: 20,
            borderRadius: 22,
            boxShadow: '0 16px 40px rgba(13, 148, 136, 0.45)',
          }}
        />
        <div style={{ fontSize: 64, fontWeight: 800, color: '#fff', letterSpacing: '-0.02em' }}>
          PerioChart
        </div>
        <div style={{ fontSize: 29, fontWeight: 600, color: '#99f6e4', marginTop: 10 }}>
          牙周检查，快人一步
        </div>
        <div style={{ fontSize: 18, color: '#ccfbf1', opacity: 0.85, marginTop: 14 }}>
          periochart.gingiva.top:18443 · /docs 开发文档 · MIT 开源
        </div>
      </div>
      <div
        style={{
          position: 'absolute',
          left: 0,
          right: 0,
          bottom: 0,
          height: 52,
          background: 'rgba(2, 29, 28, 0.8)',
          display: 'grid',
          placeItems: 'center',
          color: '#ccfbf1',
          fontSize: 18,
          zIndex: 10,
        }}
      >
        记录与统计工具 · 非医疗器械 · PRA 为文献参考分层 · 画面均为虚拟脱敏示例
      </div>
    </div>
  );
};

/** Clean multi-device showcase (promo S5) with crisp real screenshots inside device bezels. */
export const AmbientDevices: React.FC<{ t: number }> = ({ t }) => {
  const ease = Math.min(1, t / 0.65);
  const float = Math.sin(t * 1.4) * 5;
  const scale = 0.97 + t * 0.008;

  return (
    <div
      style={{
        width: 1280,
        height: 720,
        background:
          'radial-gradient(760px 440px at 78% 12%, rgba(94, 234, 212, 0.25), transparent 65%), radial-gradient(640px 380px at 18% 82%, rgba(56, 189, 248, 0.16), transparent 65%), linear-gradient(155deg, #f0fdfa 0%, #e6eef5 60%, #dce8ef 100%)',
        position: 'relative',
        overflow: 'hidden',
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        justifyContent: 'center',
      }}
    >
      {/* Top kicker badge */}
      <div
        style={{
          position: 'absolute',
          top: 28,
          background: '#0d9488',
          color: '#fff',
          padding: '6px 18px',
          borderRadius: 999,
          fontSize: 14,
          fontWeight: 700,
          letterSpacing: 0.4,
        }}
      >
        S5 · A4 一页打印 · 多端协同 · 开放开发文档
      </div>

      {/* Device trio stage */}
      <div
        style={{
          display: 'flex',
          alignItems: 'flex-end',
          justifyContent: 'center',
          gap: 34,
          marginTop: 12,
          marginBottom: 92,
          transform: `scale(${scale}) translateY(${float}px)`,
          opacity: ease,
        }}
      >
        {/* Laptop showing real full-mouth chart */}
        <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center' }}>
          <div
            style={{
              width: 560,
              height: 368,
              background: '#0f172a',
              borderRadius: '18px 18px 6px 6px',
              padding: '13px 13px 11px',
              boxShadow: '0 28px 60px rgba(15, 23, 42, 0.24)',
              border: '2px solid #334155',
            }}
          >
            <div
              style={{
                width: '100%',
                height: '100%',
                background: '#fff',
                borderRadius: 8,
                overflow: 'hidden',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                padding: 4,
              }}
            >
              <img
                src="/chart.png"
                alt="全口牙周检查表"
                style={{ maxWidth: '100%', maxHeight: '100%', objectFit: 'contain', display: 'block' }}
              />
            </div>
          </div>
          <div
            style={{
              width: 632,
              height: 15,
              borderRadius: '2px 2px 12px 12px',
              background: 'linear-gradient(180deg, #cbd5e1 0%, #94a3b8 100%)',
              boxShadow: '0 10px 24px rgba(15, 23, 42, 0.18)',
            }}
          />
          <div style={{ marginTop: 10, fontSize: 13.5, fontWeight: 700, color: '#0f766e' }}>
            网页版 / 桌面端离线或同步 · A4 一页打印 v4
          </div>
        </div>

        {/* Tablet showing real current stats & PRA */}
        <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center' }}>
          <div
            style={{
              width: 280,
              height: 356,
              background: '#0f172a',
              borderRadius: 22,
              padding: 12,
              boxShadow: '0 24px 50px rgba(15, 23, 42, 0.22)',
              border: '2px solid #334155',
            }}
          >
            <div
              style={{
                width: '100%',
                height: '100%',
                background: '#fff',
                borderRadius: 12,
                overflow: 'hidden',
                display: 'flex',
                flexDirection: 'column',
                alignItems: 'center',
                justifyContent: 'center',
                padding: 10,
                gap: 8,
              }}
            >
              <div style={{ fontSize: 12, fontWeight: 700, color: '#0f172a' }}>PRA 风险因素参考分层</div>
              <img
                src="/pra-radar.png"
                alt="PRA 参考分层雷达图"
                style={{ width: '92%', objectFit: 'contain', display: 'block' }}
              />
              <img
                src="/stats-current.png"
                alt="当次统计"
                style={{ width: '100%', objectFit: 'contain', display: 'block' }}
              />
            </div>
          </div>
          <div style={{ marginTop: 10, fontSize: 13.5, fontWeight: 700, color: '#0f766e' }}>
            平板触摸键盘 · 统计与 PRA
          </div>
        </div>

        {/* Phone showing QR v4 + Voice DSL */}
        <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center' }}>
          <div
            style={{
              width: 170,
              height: 320,
              background: '#0f172a',
              borderRadius: 26,
              padding: 9,
              boxShadow: '0 22px 46px rgba(15, 23, 42, 0.22)',
              border: '2px solid #334155',
            }}
          >
            <div
              style={{
                width: '100%',
                height: '100%',
                background: 'linear-gradient(180deg, #f0fdfa 0%, #ffffff 100%)',
                borderRadius: 18,
                padding: '18px 12px',
                display: 'flex',
                flexDirection: 'column',
                alignItems: 'center',
                justifyContent: 'space-between',
                textAlign: 'center',
              }}
            >
              <div style={{ width: 42, height: 5, borderRadius: 99, background: '#cbd5e1' }} />
              <div>
                <div style={{ fontSize: 12, fontWeight: 800, color: '#0f766e' }}>二维码 PC1: v4</div>
                <div style={{ fontSize: 10, color: '#64748b', marginTop: 2 }}>离线语音 + PerioDSL 2.0</div>
              </div>
              <svg width="106" height="106" viewBox="0 0 21 21" aria-label="示意二维码">
                <rect width="21" height="21" fill="#fff" rx="1" />
                {[
                  [0, 0, 7, 7], [14, 0, 7, 7], [0, 14, 7, 7],
                ].map(([x, y, w, h], i) => (
                  <g key={i}>
                    <rect x={x} y={y} width={w} height={h} fill="#0f172a" />
                    <rect x={x + 1} y={y + 1} width={w - 2} height={h - 2} fill="#fff" />
                    <rect x={x + 2} y={y + 2} width={w - 4} height={h - 4} fill="#0f172a" />
                  </g>
                ))}
                {[
                  [8, 1], [10, 1], [12, 1], [9, 3], [11, 3], [8, 5], [10, 6], [12, 5],
                  [1, 8], [3, 8], [5, 9], [8, 8], [10, 8], [13, 8], [16, 8], [19, 8],
                  [2, 10], [6, 10], [9, 10], [12, 10], [14, 10], [17, 10], [19, 10],
                  [0, 12], [4, 12], [8, 12], [11, 12], [15, 12], [18, 12],
                  [9, 14], [11, 14], [13, 14], [16, 14], [19, 14],
                  [8, 16], [10, 16], [12, 16], [14, 16], [17, 16],
                  [9, 18], [12, 18], [15, 18], [18, 18], [11, 20], [14, 20], [19, 20],
                ].map(([x, y], i) => (
                  <rect key={i} x={x} y={y} width={1} height={1} fill={i % 7 === 0 ? '#0d9488' : '#0f172a'} />
                ))}
              </svg>
              <div style={{ fontSize: 10, fontWeight: 700, color: '#0d9488', background: '#ccfbf1', padding: '3px 8px', borderRadius: 99 }}>
                扫码直传桌面/网页
              </div>
            </div>
          </div>
          <div style={{ marginTop: 10, fontSize: 13.5, fontWeight: 700, color: '#0f766e' }}>
            Android 辅助录入
          </div>
        </div>
      </div>

      {/* Bottom dark-teal caption band */}
      <div
        style={{
          position: 'absolute',
          left: 0,
          right: 0,
          bottom: 0,
          height: 112,
          background: 'linear-gradient(180deg, rgba(4,47,46,0.88), #042f2e)',
          color: '#fff',
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
          justifyContent: 'center',
          gap: 6,
        }}
      >
        <div style={{ fontSize: 34, fontWeight: 800 }}>A4 一页打印 · 多端协同 · 开放开发文档</div>
        <div style={{ fontSize: 18, color: '#99f6e4' }}>
          网页版 · 桌面离线/同步 · Android 辅助录入 · Docker / Windows 自部署 · @kqstone/perio-chart
        </div>
      </div>
    </div>
  );
};
