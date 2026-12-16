import type { ComponentDocument, PositionSelection, Vector3 } from './component';

export type FramePart = { selection: PositionSelection; lengthParameterId: string; riseParameterId?: string | null; startInterfaceId: string; endInterfaceId: string };
export type FrameBrace = { kind: 'horizontal' | 'diagonal'; left: number; right: number };
export type FrameSection = { horizontal: FramePart | null; diagonal: FramePart | null; braces: FrameBrace[] };
export type FramePort = { side: 'left' | 'right'; anchor: 'bottom' | 'top'; index: number };
export type UprightFrame = {
  version: 1; step: 'columns' | 'bottom' | 'regular' | 'top' | 'ports' | 'complete';
  column: FramePart; holeSeries: string; facingAxis: 'x' | '-x' | 'y' | '-y';
  widthBasis: 'outer' | 'inner' | 'center'; width: number; widthMin: number; widthMax: number;
  height: number; heightMin: number; heightMax: number; bottomHoles: number; topHoles: number;
  span: number; firstOffset: number; firstSide: 'left' | 'right'; direction: 'alternate' | 'same'; horizontalEvery: 0 | 1 | 2;
  bottom: FrameSection; regular: FrameSection; top: FrameSection; ports: FramePort[];
};
export type FrameSummary = { widthMinimum: number; widthMaximum: number; heightMinimum: number; heightMaximum: number; heights: number[]; suggestedSpan?: number;
  holes: Array<{ index: number; id: string; height: number; left: Vector3; right: Vector3 }>; removedPorts: string[] };
export type FramePreview = { document: ComponentDocument; summary: FrameSummary };
export type FrameHole = { side: 'left' | 'right'; index: number; token: number };

export function createFrame(column: FramePart, height: number, holeSeries: string): UprightFrame {
  return { version: 1, step: 'columns', column, holeSeries, facingAxis: 'x', widthBasis: 'outer', width: 1000,
    widthMin: 300, widthMax: 3000, height, heightMin: 500, heightMax: 6000, bottomHoles: 2, topHoles: 2,
    span: 4, firstOffset: 0, firstSide: 'left', direction: 'alternate', horizontalEvery: 1, bottom: { horizontal: null, diagonal: null, braces: [] },
    regular: { horizontal: null, diagonal: null, braces: [] }, top: { horizontal: null, diagonal: null, braces: [] }, ports: [] };
}
