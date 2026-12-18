export interface JointGraphNode {
  name?: string;
  extensions?: Record<string, unknown>;
}

interface JointReference {
  joint?: number;
  connectedNode?: number;
}

function jointOf(node: JointGraphNode | undefined): JointReference | undefined {
  const physics = node?.extensions?.KHR_physics_rigid_bodies as
    | { joint?: JointReference }
    | undefined;
  return physics?.joint;
}

export function validateJointGraph(nodes: readonly JointGraphNode[]): string[] {
  const errors: string[] = [];
  const parents = new Map<number, number>();
  const nameCounts = new Map<string, number>();
  nodes.forEach((node) => {
    if (node.name) nameCounts.set(node.name, (nameCounts.get(node.name) ?? 0) + 1);
  });

  nodes.forEach((node, index) => {
    const joint = jointOf(node);
    if (!joint) return;
    const connected = joint.connectedNode;
    if (
      typeof connected !== "number" ||
      !Number.isInteger(connected) ||
      connected < 0 ||
      connected >= nodes.length
    ) {
      errors.push(
        `Node[${index}] "${node.name ?? ""}" joint has invalid connectedNode ${String(connected)} (expected integer in [0, ${nodes.length - 1}])`,
      );
      return;
    }
    if (connected === index) {
      errors.push(`Node[${index}] "${node.name ?? ""}" joint cannot connect to itself`);
    }
    parents.set(index, connected);
    if (node.name && (nameCounts.get(node.name) ?? 0) > 1) {
      errors.push(`Joint node "${node.name}" is ambiguous because its name is duplicated`);
    }
    const targetName = nodes[connected]?.name;
    if (targetName && (nameCounts.get(targetName) ?? 0) > 1) {
      errors.push(`Joint target "${targetName}" is ambiguous because its name is duplicated`);
    }
  });

  const visited = new Set<number>();
  for (const start of parents.keys()) {
    if (visited.has(start)) continue;
    const path = new Set<number>();
    const chain: number[] = [];
    let current: number | undefined = start;
    while (current !== undefined && !visited.has(current)) {
      if (path.has(current)) {
        errors.push(`Joint graph contains a cycle involving Node[${current}] "${nodes[current]?.name ?? ""}"`);
        break;
      }
      path.add(current);
      chain.push(current);
      current = parents.get(current);
    }
    chain.forEach((index) => visited.add(index));
  }
  return [...new Set(errors)];
}
