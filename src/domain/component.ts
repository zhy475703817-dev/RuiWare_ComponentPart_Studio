export type Vector3 = [number, number, number];
export type ParameterValue = number | string | boolean;

export type PartTemplateReference = {
  templateKind?: "part" | "component";
  publicationId: string;
  templateId: string;
  version: number;
  sha256: string;
};

export type PartInterface = {
  id: string;
  name: string;
  type: "plane" | "axis" | "point";
  tags: string[];
  connectionTypeId?: string | null;
  /** Interface type IDs this interface explicitly declares as connectable. */
  connectableTypeIds?: string[];
  declarationMode?: "staticGeometry" | "featureDerived";
  interfaceType?: string;
  locatingType?: string;
  role?: string;
  geometryRefs?: string[];
  parameterRefs?: string[];
  description?: string;
  required?: boolean;
  /** Connection gender used by compatibility analysis. Legacy templates may encode this in tags. */
  connectionGender?: "male" | "female" | "neutral";
  /** Physical connection envelope. Values are millimetres unless a unit is provided. */
  interfaceSize?: { diameter?: number; width?: number; height?: number; depth?: number; tolerance?: number; unit?: string };
  connectionMethod?: string;
  referenceFrame?: { originRef?: string | null; axis: "x" | "y" | "z" | "-x" | "-y" | "-z" };
  mating?: MatingContract;
  hardware?: InterfaceHardware;
  region?: { mode?: string; uStart?: number; vStart?: number; uSpan?: number; vSpan?: number; uSpanExpression?: string; vSpanExpression?: string; countExpression?: string };
};

export type HardwareItem = { category?: string; name: string; specification: string; quantity: number };
export type InterfaceHardware = {
  mode: "auto" | "manual" | "none";
  items?: HardwareItem[];
  note?: string | null;
  /** Explicit selection; absent on legacy configurations until reviewed. */
  scenarioId?: string | null;
};

export type ComponentInterfaceType = { id: string; label: string };

export type MatingDimension = {
  nominal: number;
  lowerTolerance: number;
  upperTolerance: number;
  unit: "mm" | "cm" | "m" | "in";
  parameterRef?: string | null;
};
export type MatingContract = {
  version: number;
  family: string;
  role: string;
  standardId?: string | null;
  connectionMethod?: string | null;
  dimensions: Record<string, MatingDimension>;
  allowedRelations: Array<"贴合" | "同轴" | "重合">;
  capacity: number;
};

export type MemberParameterDefinition = {
  id: string;
  label: string;
  unit: string;
  valueType: string;
  minimum: number | null;
  maximum: number | null;
  default: number | string | boolean;
  allowedValues?: ParameterValue[];
};

export type ResolvedPartInterface = {
  id: string;
  sourceInterfaceId: string;
  declarationMode: string;
  interfaceType: string;
  geometryRefs: string[];
  parameterRefs: string[];
  region: { mode: "rectangle"; uStart: number; vStart: number; uSpan: number; vSpan: number } | null;
  sourceFeatureRuleId?: string | null;
  sourceFeatureId?: string | null;
};

export type ComponentMember = {
  id: string;
  name: string;
  code: string;
  role: string;
  template: PartTemplateReference;
  position: Vector3;
  rotation: Vector3;
  planarMovement?: boolean;
  parameterValues: Record<string, ParameterValue>;
  parameterDefinitions?: MemberParameterDefinition[];
  resolvedInterfaces?: ResolvedPartInterface[];
  generatedBy?: string | null;
  generatedIndex?: number | null;
  interfaces: PartInterface[];
  instanceDocument?: ComponentDocument | null;
};

/** Selection groups share world-space member poses; nesting never changes geometry. */
export type ComponentGroup = { id: string; name: string; memberIds: string[]; parentId?: string };

export type InterfaceSource = { memberId: string; interfaceId: string };
export type InterfaceSelection = InterfaceSource;
export type Mate = { id: string; from: InterfaceSource; to: InterfaceSource; relation: "贴合" | "同轴" | "重合"; offset: number };
export type ComponentPort = { id: string; name: string; source: InterfaceSource; tags: string[]; interface?: PartInterface };
export type ComponentSlot = {
  id: string;
  name: string;
  required: boolean;
  /** Interface in the existing component that defines this replacement slot. */
  baseInterface: InterfaceSource | null;
  /** Member currently occupying the slot; interfaceId must be set with it. */
  memberId: string | null;
  interfaceId: string | null;
};
export type ComponentParameter = { id: string; label: string; value: number | null; unit: string; min: number; max: number };
export type ParameterBinding = { id: string; parameterId: string; memberId: string; memberParameterId: string };
export type ComponentPattern = { id: string; label: string; memberIds: string[]; countParameterId: string; spacingParameterId: string; axis: "x" | "y" | "z" };
export type BraceGenerationRule = {
  enabled?: boolean;
  id: string; label: string; heightParameterId: string; pitchParameterId: string; bottomOffsetParameterId: string; topClearanceParameterId: string;
  leftColumnMemberId: string; rightColumnMemberId: string; horizontalMemberId: string; diagonalMemberId: string;
  horizontalLeftInterfaceId: string; horizontalRightInterfaceId: string; diagonalLeftInterfaceId: string; diagonalRightInterfaceId: string;
  connectionMode?: "geometry" | "mates";
  horizontalRelation?: "贴合" | "同轴" | "重合"; diagonalRelation?: "贴合" | "同轴" | "重合";
  leftColumnInterfacePattern?: string; rightColumnInterfacePattern?: string; diagonalLeftColumnInterfacePattern?: string; diagonalRightColumnInterfacePattern?: string;
  columnInterfaceIndexStart?: number; columnInterfaceIndexStep?: number; diagonalColumnInterfaceIndexStep?: number; diagonalColumnInterfaceIndexStart?: number;
  diagonalPitchParameterId?: string; diagonalAlternate?: boolean;
  remainderPolicy?: "reject" | "top-clearance"; generatedMemberPrefix?: string;
};
export type ComponentRule = { id: string; kind?: "constraint" | "composition"; label?: string; expression: string };
export type ConnectionType = "螺栓连接" | "焊接" | "卡扣连接" | "插接" | "铆接" | "胶接" | "型材槽连接" | "销钉连接" | "插接/卡扣" | "自定义";
export type EvidenceFile = { id: string; fileName: string; mediaType: string; size: number; sha256: string; dataUrl?: string | null };
export type ConnectionMethod = { mode: "preset" | "custom"; value: string; details: string };
export type EvidenceAttachment = { id: string; name: string; mediaType: string; size: number; addedAt: string };
export type ComponentDefinition = {
  name: string;
  code: string;
  category: string;
  description: string;
  projectCode: string;
  owner: string;
  organization: string;
  searchTags: string[];
  partConnectionType: ConnectionType;
  partConnectionCustom: string;
  componentConnectionType: ConnectionType;
  componentConnectionCustom: string;
  designConstraints: string;
  evidenceFiles: EvidenceFile[];
  connectionForms: { internal: ConnectionMethod; interComponent: ConnectionMethod };
  evidence: EvidenceAttachment[];
};

export type GeometryEndpoint = { path: string[]; interfaceId: string };
export type GeometryRelation = { id: string; a: GeometryEndpoint; b: GeometryEndpoint; mode: "coincident" | "preserve-offset" | "plane" | "axis"; origin: "existing" | "inferred" | "user"; offset: Vector3; normalDot?: number | null };
export type GeometryLock = { path: string[]; parameterId?: string | null };
export type GeometryDesign = { version: 1; axes: "xyz"; anchor: "bottom-center"; locks: GeometryLock[]; relations: GeometryRelation[]; dimensions: Vector3; solverVersion: string; inputHash: string; verified: boolean; interfaceSnapshots?: Array<Record<string, unknown>>; verification?: Record<string, unknown> };

export type PositionSelection = {
  template: PartTemplateReference;
  variantId?: string | null;
  parameterValues: Record<string, ParameterValue>;
};
export type AssemblyPlan = {
  recipeId: "upright-frame" | "beam" | null;
  recipeVersion: 1;
  selections: Record<string, PositionSelection>;
  positionMemberIds: Record<string, string>;
  confirmedSelectionHash: string | null;
};
export type ComponentDocument = {
  schemaVersion: "component-1.0" | "component-1.1";
  templateKind: "component";
  revision: number;
  unitSystem: "mm-kg-s";
  coordinateSystem: "right-handed-z-up";
  definition: ComponentDefinition;
  assembly: { members: ComponentMember[]; mates: Mate[]; groups?: ComponentGroup[] };
  ports: ComponentPort[];
  interfaceTypes: ComponentInterfaceType[];
  slots: ComponentSlot[];
  parameters: ComponentParameter[];
  bindings: ParameterBinding[];
  patterns: ComponentPattern[];
  braceGenerationRules?: BraceGenerationRule[];
  rules: ComponentRule[];
  geometryDesign?: GeometryDesign | null;
  assemblyPlan?: AssemblyPlan | null;
  uprightFrame?: import('./uprightFrame').UprightFrame | null;
};

export function createComponentDocument(): ComponentDocument {
  return {
    schemaVersion: "component-1.0", templateKind: "component", revision: 1,
    unitSystem: "mm-kg-s", coordinateSystem: "right-handed-z-up",
    definition: {
      name: "横梁组件", code: "", category: "货架组件", description: "由多个已发布零部件组成的可复用组件模板",
      projectCode: "", owner: "", organization: "", searchTags: [],
      partConnectionType: "螺栓连接", partConnectionCustom: "",
      componentConnectionType: "螺栓连接", componentConnectionCustom: "",
      connectionForms: {
        internal: { mode: "preset", value: "螺栓连接", details: "" },
        interComponent: { mode: "preset", value: "插接/卡扣", details: "" },
      },
      designConstraints: "", evidenceFiles: [], evidence: [],
    },
    assembly: { members: [], mates: [] }, ports: [], interfaceTypes: [], slots: [], bindings: [], patterns: [], braceGenerationRules: [],
    parameters: [
      { id: "componentLength", label: "组件总长", value: 2400, unit: "mm", min: 1000, max: 6000 },
      { id: "componentWidth", label: "组件总宽", value: 600, unit: "mm", min: 100, max: 3000 },
      { id: "componentHeight", label: "组件总高", value: 1800, unit: "mm", min: 300, max: 8000 },
    ],
    rules: [{ id: "rule-1", kind: "constraint", label: "工程限制", expression: "组件总长必须在 1000~6000 mm 范围内" }],
  };
}

export function hasInterface(document: ComponentDocument, source: InterfaceSource): boolean {
  return getInterface(document, source) !== undefined;
}

export function getInterface(document: ComponentDocument, source: InterfaceSource): PartInterface | undefined {
  return document.assembly.members.find(member => member.id === source.memberId)?.interfaces.find(item => item.id === source.interfaceId);
}

export function samePartInterface(a: PartInterface | undefined, b: PartInterface | undefined): boolean {
  const normalize = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(normalize);
    if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).sort(([left], [right]) => left.localeCompare(right)).map(([key, item]) => [key, normalize(item)]));
    return value;
  };
  return JSON.stringify(normalize(a)) === JSON.stringify(normalize(b));
}
