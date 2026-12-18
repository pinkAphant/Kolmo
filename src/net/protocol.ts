import { z } from "zod";
import { WireRuleSchema, type WireRule } from "../authoring/index.ts";
import type { PersistentPartRecord } from "../ecs/headless.ts";

const Vec3Schema = z.tuple([z.number().finite(), z.number().finite(), z.number().finite()]);
const QuatSchema = z.tuple([
    z.number().finite(),
    z.number().finite(),
    z.number().finite(),
    z.number().finite(),
]);
const DamageWordsSchema = z.tuple([
    z.number().int().nonnegative(),
    z.number().int().nonnegative(),
    z.number().int().nonnegative(),
    z.number().int().nonnegative(),
    z.number().int().nonnegative(),
]);

export const C12RoomPieceSchema = z.object({
    id: z.string().min(1).max(128),
    kind: z.string().min(1).max(64),
    position: Vec3Schema,
    yawStep: z.number().int(),
    ownerId: z.string().max(128).optional(),
    updatedAtMs: z.number().int().nonnegative(),
});

export type C12RoomPiece = z.infer<typeof C12RoomPieceSchema>;

export const PersistentPartRecordSchema: z.ZodType<PersistentPartRecord> = z.object({
    partId: z.string().min(1).max(128),
    donorVehicleId: z.string().max(128),
    socketName: z.string().max(128),
    damageRevision: z.number().int().nonnegative(),
    ownerId: z.string().max(128),
    glbKey: z.string().max(256),
    damageWords: DamageWordsSchema,
});

export const KolmoRoomCommandSchema = z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("c12:place"), piece: C12RoomPieceSchema }),
    z.object({ kind: z.literal("c12:remove"), id: z.string().min(1).max(128) }),
    z.object({ kind: z.literal("part:upsert"), part: PersistentPartRecordSchema }),
    z.object({ kind: z.literal("part:remove"), partId: z.string().min(1).max(128) }),
    z.object({ kind: z.literal("wire:upsert"), rule: WireRuleSchema }),
    z.object({ kind: z.literal("wire:remove"), id: z.string().min(1).max(128) }),
    z.object({
        kind: z.literal("meta:set"),
        key: z.string().min(1).max(128),
        value: z.string().max(16384),
    }),
]);

export type KolmoRoomCommand = z.infer<typeof KolmoRoomCommandSchema>;

export const PeerPoseSchema = z.object({
    peerId: z.string().min(1).max(128),
    position: Vec3Schema,
    quaternion: QuatSchema,
    vehicleId: z.string().max(128).nullable(),
});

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
    z.object({
        type: z.literal("room:command"),
        reqId: z.string().max(64).optional(),
        command: KolmoRoomCommandSchema,
    }),
    z.object({
        type: z.literal("room:sync"),
    }),
    z.object({
        type: z.literal("peer:pose"),
        pose: PeerPoseSchema,
    }),
]);

export type KolmoRoomClientMessage = z.infer<typeof KolmoRoomClientMessageSchema>;

export type KolmoRoomServerMessage =
    | {
          readonly type: "room:snapshot";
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
      };
