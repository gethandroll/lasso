import type { Unit, WaveView } from '../../../src/shared/records';
import './detail.css';

const BOX_W = 108;
const BOX_H = 44;
const PAD = 4;
const GAP = 20;
const GATE_GAP = 60;
const MID = PAD + BOX_H / 2;
const LABEL_Y = PAD + BOX_H + 14;
const short = (text: string, max: number) => (text.length > max ? `${text.slice(0, max - 1)}…` : text);

/** The waves left to right, one clickable square box each with unit progress, joined by a line; a gate is a small diamond after its wave. */
export function WaveChart({
  waves,
  units = [],
  selected,
  onSelect,
}: {
  waves: WaveView[];
  units?: Unit[];
  selected?: string;
  onSelect?: (waveName: string) => void;
}) {
  if (waves.length === 0) return null;
  let x = PAD;
  const placed = waves.map((wave) => {
    const left = x;
    x += BOX_W + (wave.gate ? GATE_GAP : GAP);
    const waveUnits = units.filter((u) => u.wave === wave.name);
    const done = waveUnits.filter((u) => u.state === 'done').length;
    return { wave, left, total: waveUnits.length, done };
  });
  const width = x - GAP + PAD + (waves[waves.length - 1].gate ? 24 : 0);
  const height = LABEL_Y + 6;
  const label = `Waves: ${waves.map((wave) => `${wave.name} ${wave.state}${wave.gate ? `, then ${wave.gate}` : ''}`).join('; ')}`;
  return (
    <div class="dt-chart">
      <svg role="img" aria-label={label} width={width} height={height} viewBox={`0 0 ${width} ${height}`}>
        {placed.map(({ wave, left, total, done }, i) => {
          const gap = wave.gate ? GATE_GAP : GAP;
          const centre = left + BOX_W + gap / 2;
          const isSelected = selected === wave.name;
          return (
            <g key={i} class="wc-node" onClick={() => onSelect?.(wave.name)}>
              {(i < placed.length - 1 || wave.gate) && (
                <line class="wc-line" x1={left + BOX_W} y1={MID} x2={i < placed.length - 1 ? left + BOX_W + gap : centre} y2={MID} />
              )}
              <rect class={`wc-box ${wave.state}${isSelected ? ' selected' : ''}`} x={left} y={PAD} width={BOX_W} height={BOX_H} />
              <text class={`wc-name ${wave.state}`} x={left + BOX_W / 2} y={total > 0 ? PAD + 19 : MID + 4} text-anchor="middle">
                {short(wave.name, 14)}
              </text>
              {total > 0 && (
                <text class={`wc-count ${wave.state}`} x={left + BOX_W / 2} y={PAD + 34} text-anchor="middle">
                  {`${done}/${total} units`}
                </text>
              )}
              {wave.gate && (
                <>
                  <polygon class="wc-diamond" points={`${centre},${MID - 7} ${centre + 7},${MID} ${centre},${MID + 7} ${centre - 7},${MID}`} />
                  <text class="wc-gate" x={centre} y={LABEL_Y} text-anchor="middle">
                    {short(wave.gate, 18)}
                  </text>
                </>
              )}
            </g>
          );
        })}
      </svg>
    </div>
  );
}
