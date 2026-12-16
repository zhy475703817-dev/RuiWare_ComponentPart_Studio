import { Html, Line } from '@react-three/drei';
import { useEffect, useRef, useState } from 'react';
import { useThree } from '@react-three/fiber';
import type { Vector3 as ThreeVector3 } from 'three';
import type { FrameHole, FrameSummary, UprightFrame } from '../domain/uprightFrame';
import type { Vector3 } from '../domain/component';

export function FrameOverlay({ summary, plan, onPick }: { summary: FrameSummary; plan: UprightFrame; onPick: (hole: FrameHole) => void }) {
  const [hover, setHover] = useState('');
  const [clicked, setClicked] = useState<Set<string>>(new Set());
  const { camera, controls } = useThree();
  const framed = useRef(false);
  useEffect(() => setClicked(new Set()), [plan]);
  useEffect(() => {
    if (framed.current || !controls || !summary.holes?.length) return;
    const orbit = controls as unknown as { target: ThreeVector3; update: () => void };
    const distance = Math.max(plan.width, plan.height) * 1.6;
    camera.position.set(distance, -distance, plan.height / 2 + distance * .55);
    orbit.target.set(0, 0, plan.height / 2);
    orbit.update(); framed.current = true;
  }, [camera, controls, summary, plan]);
  if (!summary.holes?.length) return null;
  const line: Vector3[] = [[-plan.width / 2, -80, -40], [plan.width / 2, -80, -40]];
  return <group>
    <Line points={line} color="#176481" lineWidth={2}/>
    <Html position={[0, -80, -40]} center><span style={{ whiteSpace: 'nowrap', color: '#16495d', fontSize: 12 }}>{({ outer: '外侧总宽', inner: '内侧净距', center: '两柱中心距' })[plan.widthBasis]} {plan.width} mm</span></Html>
    <Html position={[-plan.width / 2 - 100, 0, plan.height / 2]} center><span style={{ whiteSpace: 'nowrap', fontSize: 12 }}>高度 {plan.height} mm</span></Html>
    {summary.holes.flatMap(h => (['left', 'right'] as const).map(side => {
      const key = `${side}-${h.index}`;
      const saved = plan.ports.some(p => p.side === side && (p.anchor === 'bottom' ? p.index : summary.holes.length - 1 - p.index) === h.index);
      return <group key={key} position={h[side]}>
        <mesh userData={{ frameHole: true }} onPointerOver={e => { e.stopPropagation(); setHover(key); }} onPointerOut={() => setHover('')}
          onClick={e => { e.stopPropagation(); onPick({ side, index: h.index, token: Date.now() }); setClicked(current => { const next = new Set(current); if (next.has(key)) next.delete(key); else next.add(key); return next; }); }}>
          <sphereGeometry args={[hover === key ? 9 : 6, 10, 8]}/><meshBasicMaterial color={saved !== clicked.has(key) ? '#e5a000' : '#08a4c4'} depthTest={false}/>
        </mesh>
        {hover === key && <Html position={[0, 0, 14]} center style={{ pointerEvents: 'none', whiteSpace: 'nowrap', fontSize: 12 }}>{side === 'left' ? '左' : '右'}柱 · 第{h.index + 1}孔</Html>}
      </group>;
    }))}
  </group>;
}
