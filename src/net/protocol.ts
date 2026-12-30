import { WorkshopAction } from "./workshop.ts";
import { z } from "zod";
import { WireRuleSchema, type WireRule } from "../authoring/index.ts";
import type { PersistentPartRecord } from "../ecs/headless.ts";

const coordinate = z.number().min(-1e6).max(1e6);
const Vec3Schema = z.tuple([coordinate, coordinate, coordinate]);
const LocalPoint = Vec3Schema.refine(p => p.every(x => Math.abs(x) <= 100));
const Identifier = z.string().min(1).max(128).refine(id => !Object.hasOwn(Object.prototype, id));
export function peerTemplate<T>(templates: Readonly<Record<string, T>>, id?: string | null): T | undefined {
    return id && !Object.hasOwn(Object.prototype, id) && Object.hasOwn(templates, id) ? templates[id] : undefined;
}
const QuatSchema = z.tuple([
    z.number().finite(),
    z.number().finite(),
    z.number().finite(),
    z.number().finite(),
]).refine(q => Math.abs(Math.hypot(...q) - 1) < 0.02);
const DamageWordsSchema = z.tuple([
    z.number().int().nonnegative(),
    z.number().int().nonnegative(),
    z.number().int().nonnegative(),
    z.number().int().nonnegative(),
    z.number().int().nonnegative(),
]);

export const C12RoomPieceSchema = z.strictObject({
    id: Identifier,
    kind: Identifier.refine(s=>s.length<=64),
    position: Vec3Schema,
    yawStep: z.number().int(),
    ownerId: z.string().max(128).optional(),
    updatedAtMs: z.number().int().nonnegative(),
});

export type C12RoomPiece = z.infer<typeof C12RoomPieceSchema>;

export const PersistentPartRecordSchema: z.ZodType<PersistentPartRecord> = z.strictObject({
    partId: Identifier,
    donorVehicleId: z.string().max(128),
    socketName: z.string().max(128),
    damageRevision: z.number().int().nonnegative(),
    ownerId: z.string().max(128),
    glbKey: z.string().max(256),
    damageWords: DamageWordsSchema,
});

export const KolmoRoomCommandSchema = z.discriminatedUnion("kind", [
    z.strictObject({kind:z.literal("workshop"),action: WorkshopAction}),
    z.strictObject({ kind: z.literal("c12:place"), piece: C12RoomPieceSchema }),
    z.strictObject({ kind: z.literal("c12:remove"), id: Identifier }),
    z.strictObject({ kind: z.literal("part:upsert"), part: PersistentPartRecordSchema }),
    z.strictObject({ kind: z.literal("part:remove"), partId: Identifier }),
    z.strictObject({ kind: z.literal("wire:upsert"), rule: WireRuleSchema }),
    z.strictObject({ kind: z.literal("wire:remove"), id: Identifier }),
    z.strictObject({
        kind: z.literal("meta:set"),
        key: Identifier,
        value: z.string().max(16384),
    }),
]);

export type KolmoRoomCommand = z.infer<typeof KolmoRoomCommandSchema>;

export const PeerWheelSchema = z.strictObject({
    name: Identifier,
    position: LocalPoint,
    quaternion: QuatSchema,
});

export const PeerPoseSchema = z.strictObject({
    peerId: Identifier,
    position: Vec3Schema,
    quaternion: QuatSchema,
    vehicleId: Identifier.nullable(),
    wheels: z.array(PeerWheelSchema).max(16).optional(),
    templateId: Identifier.optional(),
    seatIndex: z.literal(0).optional(),
    seatOffset: LocalPoint.optional(),
    seatRotation: QuatSchema.optional(),
    steering: QuatSchema.optional(),
    door: z.number().min(0).max(Math.PI).optional(),
    progress: z.number().min(0).max(1).optional(),
    phase: z.enum(["entering", "seated", "exiting"]).optional(),
}).refine(p => p.vehicleId !== null || (!p.phase && !p.wheels && !p.templateId && !p.seatOffset &&
    p.seatIndex === undefined && p.progress === undefined && !p.steering && !p.seatRotation && p.door === undefined));

export type PeerPose = z.infer<typeof PeerPoseSchema>;

export interface KolmoRoomSnapshot {
    readonly roomId: string;
    readonly revision: number;
    readonly c12Pieces: readonly C12RoomPiece[];
    readonly persistentParts: readonly PersistentPartRecord[];
    readonly wireRules: readonly WireRule[];
    readonly meta: Readonly<Record<string, string>>;
}

export const KolmoRoomClientMessageSchema = z.discriminatedUnion("type", [
    z.strictObject({
        type: z.literal("room:resume"),
        key: z.string().uuid(),
    }),
    z.strictObject({
        type: z.literal("room:command"),
        reqId: z.string().max(64).optional(),
        command: KolmoRoomCommandSchema,
    }),
    z.strictObject({
        type: z.literal("room:sync"),
    }),
    z.strictObject({
        type: z.literal("peer:pose"),
        pose: PeerPoseSchema,
    }),
]);

export type KolmoRoomClientMessage = z.infer<typeof KolmoRoomClientMessageSchema>;

export type KolmoRoomServerMessage =
    | {
          readonly type: "room:snapshot";
          readonly selfId?: string;
          readonly snapshot: KolmoRoomSnapshot;
      }
    | {
          readonly type: "room:applied";
          readonly revision: number;
          readonly actorId: string;
          readonly reqId?: string;
          readonly command: KolmoRoomCommand;
      }
    | {
          readonly type: "room:error";
          readonly reqId?: string;
          readonly error: string;
      }
    | {
          readonly type: "peer:pose";
          readonly pose: PeerPose;
      }
    | {
          readonly type: "peer:left";
          readonly peerId: string;
      };

const SnapshotSchema = z.strictObject({
    roomId: z.string(),
    revision: z.number().int().nonnegative(),
    c12Pieces: z.array(C12RoomPieceSchema),
    persistentParts: z.array(PersistentPartRecordSchema),
    wireRules: z.array(WireRuleSchema),
    meta: z.record(z.string(), z.string()),
});

export const KolmoRoomServerMessageSchema = z.discriminatedUnion("type", [
    z.strictObject({ type: z.literal("room:snapshot"), snapshot: SnapshotSchema, selfId:Identifier.optional() }),
    z.strictObject({ type: z.literal("room:applied"), revision: z.number().int().nonnegative(), actorId: z.string(), reqId: z.string().optional(), command: KolmoRoomCommandSchema }),
    z.strictObject({ type: z.literal("room:error"), reqId: z.string().optional(), error: z.string() }),
    z.strictObject({ type: z.literal("peer:pose"), pose: PeerPoseSchema }),
    z.strictObject({ type: z.literal("peer:left"), peerId: Identifier }),
]);
