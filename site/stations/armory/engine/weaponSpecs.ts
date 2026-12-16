import {
  AmmoCrafterSpec,
  IkAnchorId,
  ModularLoadout,
  PhysicsTuning,
  WeaponArchetypeConfig,
  WeaponArchetypeId,
} from '../types/physicsSchema';

/**
 * Right-handed glTF/Three.js coordinate system (SI meters, 1 unit = 1 meter):
 *  +Z = muzzle forward, +Y = up, -X = shooter's right, +X = shooter's left
 */
export const WEAPON_ARCHETYPES: Record<WeaponArchetypeId, WeaponArchetypeConfig> = {
  pistol: {
    id: 'pistol',
    name: 'Semi-Auto Pistol',
    shortName: 'Semi-Auto Pistol',
    caliberLabel: '9×19mm',
    magCapacity: 15,
    fireRateHz: 9.0,
    manualCycleRequired: false,
    defaultBlowbackImpulse: 5.4,
    railLengthM: 0.072,
    railPos: [0, 0.04, 0.076],
    underRailPos: [0, -0.011, 0.092],
    underRailLengthM: 0.06,
    muzzlePos: [0, 0.022, 0.148],
    joints: [
      {
        id: 'joint_pistol_slide',
        nodeName: 'Slide_Blowback',
        connectedNodeName: 'Receiver',
        semanticRole: 'slide_blowback',
        jointType: 'prismatic',
        axis: [2],
        limits: { min: -0.055, max: 0.0, stiffness: 4200, damping: 120 },
        drive: {
          type: 'linear',
          mode: 'force',
          positionTarget: 0.0,
          velocityTarget: 0.0,
          stiffness: 880,
          damping: 32,
        },
        massKg: 0.34,
        colliderShape: 'box',
        colliderExtents: [0.028, 0.032, 0.19],
      },
      {
        id: 'joint_pistol_hammer',
        nodeName: 'Hammer_Revolute',
        connectedNodeName: 'Receiver',
        semanticRole: 'hammer',
        jointType: 'revolute',
        axis: [0],
        limits: { min: 0.0, max: 0.55, stiffness: 600, damping: 18 },
        drive: {
          type: 'angular',
          mode: 'force',
          positionTarget: 0.0,
          velocityTarget: 0.0,
          stiffness: 420,
          damping: 16,
        },
        massKg: 0.04,
        colliderShape: 'box',
        colliderExtents: [0.01, 0.026, 0.02],
      },
      {
        id: 'joint_pistol_trigger',
        nodeName: 'Trigger_Revolute',
        connectedNodeName: 'Receiver',
        semanticRole: 'trigger',
        jointType: 'revolute',
        axis: [0],
        limits: { min: 0.0, max: 0.36, stiffness: 500, damping: 14 },
        drive: {
          type: 'angular',
          mode: 'force',
          positionTarget: 0.0,
          velocityTarget: 0.0,
          stiffness: 88,
          damping: 1.9,
        },
        massKg: 0.024,
        colliderShape: 'box',
        colliderExtents: [0.009, 0.028, 0.014],
      },
      {
        id: 'joint_pistol_chamber',
        nodeName: 'Chamber_Breech',
        connectedNodeName: 'Receiver',
        semanticRole: 'chamber_breech',
        jointType: 'prismatic',
        axis: [2],
        limits: { min: -0.016, max: 0.0, stiffness: 1200, damping: 40 },
        drive: {
          type: 'linear',
          mode: 'force',
          positionTarget: 0.0,
          velocityTarget: 0.0,
          stiffness: 600,
          damping: 26,
        },
        massKg: 0.08,
        colliderShape: 'cylinder',
        colliderExtents: [0.012, 0.048, 0.012],
      },
      {
        id: 'joint_pistol_mag',
        nodeName: 'Magazine_Well',
        connectedNodeName: 'Receiver',
        semanticRole: 'magazine_well',
        jointType: 'prismatic',
        axis: [1],
        limits: { min: -0.18, max: 0.0, stiffness: 2500, damping: 75 },
        drive: {
          type: 'linear',
          mode: 'force',
          positionTarget: 0.0,
          velocityTarget: 0.0,
          stiffness: 460,
          damping: 28,
        },
        massKg: 0.24,
        colliderShape: 'box',
        colliderExtents: [0.022, 0.115, 0.036],
      },
    ],
    anchors: [
      { id: 'IK_Palm_Primary', label: 'Primary Palm', color: '#38bdf8', defaultLocalPos: [0, -0.068, -0.052], parentNode: 'Receiver' },
      { id: 'IK_Index_Trigger', label: 'Trigger Index', color: '#f43f5e', defaultLocalPos: [-0.008, -0.016, 0.004], parentNode: 'Trigger_Revolute' },
      { id: 'IK_Thumb_Safety', label: 'Thumb Safety', color: '#f59e0b', defaultLocalPos: [0.018, 0.006, -0.056], parentNode: 'Receiver' },
      { id: 'IK_Palm_Forend', label: 'Forend Support', color: '#a855f7', defaultLocalPos: [0.016, -0.058, -0.018], parentNode: 'Receiver' },
      { id: 'Socket_Muzzle', label: 'Muzzle Socket', color: '#22c55e', defaultLocalPos: [0, 0.022, 0.158], parentNode: 'Receiver' },
      { id: 'Socket_Eject', label: 'Ejection Port', color: '#eab308', defaultLocalPos: [-0.018, 0.024, 0.028], parentNode: 'Receiver' },
    ],
  },

  revolver: {
    id: 'revolver',
    name: 'Revolver',
    shortName: 'Revolver',
    caliberLabel: '.44 Mag',
    magCapacity: 8,
    fireRateHz: 4.5,
    manualCycleRequired: false,
    defaultBlowbackImpulse: 4.8,
    railLengthM: 0.11,
    railPos: [0, 0.053, 0.062],
    underRailPos: [0, 0.0074, 0.168],
    underRailLengthM: 0.06,
    muzzlePos: [0, 0.0377, 0.252],
    joints: [
      {
        id: 'joint_revolver_cylinder',
        nodeName: 'Slide_Blowback',
        connectedNodeName: 'Chamber_Breech',
        semanticRole: 'slide_blowback',
        jointType: 'revolute',
        axis: [2],
        limits: { min: -6.2832, max: 6.2832, stiffness: 800, damping: 24 },
        drive: {
          type: 'angular',
          mode: 'force',
          positionTarget: 0.0,
          velocityTarget: 0.0,
          stiffness: 440,
          damping: 22,
        },
        massKg: 0.42,
        colliderShape: 'cylinder',
        colliderExtents: [0.0218, 0.056, 0.0218],
      },
      {
        id: 'joint_revolver_crane',
        nodeName: 'Chamber_Breech',
        connectedNodeName: 'Receiver',
        semanticRole: 'chamber_breech',
        jointType: 'revolute',
        axis: [2],
        limits: { min: -1.48, max: 0.0, stiffness: 680, damping: 24 },
        drive: {
          type: 'angular',
          mode: 'force',
          positionTarget: 0.0,
          velocityTarget: 0.0,
          stiffness: 310,
          damping: 20,
        },
        massKg: 0.14,
        colliderShape: 'box',
        colliderExtents: [0.016, 0.024, 0.056],
      },
      {
        id: 'joint_revolver_hammer',
        nodeName: 'Hammer_Revolute',
        connectedNodeName: 'Receiver',
        semanticRole: 'hammer',
        jointType: 'revolute',
        axis: [0],
        limits: { min: 0.0, max: 0.65, stiffness: 640, damping: 18 },
        drive: {
          type: 'angular',
          mode: 'force',
          positionTarget: 0.0,
          velocityTarget: 0.0,
          stiffness: 460,
          damping: 16,
        },
        massKg: 0.05,
        colliderShape: 'box',
        colliderExtents: [0.01, 0.028, 0.022],
      },
      {
        id: 'joint_revolver_trigger',
        nodeName: 'Trigger_Revolute',
        connectedNodeName: 'Receiver',
        semanticRole: 'trigger',
        jointType: 'revolute',
        axis: [0],
        limits: { min: 0.0, max: 0.36, stiffness: 520, damping: 14 },
        drive: {
          type: 'angular',
          mode: 'force',
          positionTarget: 0.0,
          velocityTarget: 0.0,
          stiffness: 88,
          damping: 1.9,
        },
        massKg: 0.024,
        colliderShape: 'box',
        colliderExtents: [0.009, 0.028, 0.014],
      },
      {
        id: 'joint_revolver_speedloader',
        nodeName: 'Magazine_Well',
        connectedNodeName: 'Chamber_Breech',
        semanticRole: 'magazine_well',
        jointType: 'prismatic',
        axis: [2],
        limits: { min: -0.045, max: 0.0, stiffness: 1800, damping: 55 },
        drive: {
          type: 'linear',
          mode: 'force',
          positionTarget: 0.0,
          velocityTarget: 0.0,
          stiffness: 420,
          damping: 26,
        },
        massKg: 0.14,
        colliderShape: 'cylinder',
        colliderExtents: [0.016, 0.038, 0.016],
      },
    ],
    anchors: [
      { id: 'IK_Palm_Primary', label: 'Primary Palm', color: '#38bdf8', defaultLocalPos: [0, -0.068, -0.052], parentNode: 'Receiver' },
      { id: 'IK_Index_Trigger', label: 'Trigger Index', color: '#f43f5e', defaultLocalPos: [0.008, -0.016, 0.004], parentNode: 'Trigger_Revolute' },
      { id: 'IK_Thumb_Safety', label: 'Thumb Safety', color: '#f59e0b', defaultLocalPos: [0.018, 0.028, -0.038], parentNode: 'Receiver' },
      { id: 'IK_Palm_Forend', label: 'Forend Support', color: '#a855f7', defaultLocalPos: [-0.016, -0.058, -0.018], parentNode: 'Receiver' },
      { id: 'Socket_Muzzle', label: 'Muzzle Socket', color: '#22c55e', defaultLocalPos: [0, 0.0377, 0.262], parentNode: 'Receiver' },
      { id: 'Socket_Eject', label: 'Ejection Port', color: '#eab308', defaultLocalPos: [0.036, 0.024, -0.018], parentNode: 'Receiver' },
    ],
  },

  shotgun: {
    id: 'shotgun',
    name: 'Pump Shotgun',
    shortName: 'Pump Shotgun',
    caliberLabel: '12-Gauge',
    magCapacity: 6,
    fireRateHz: 2.2,
    manualCycleRequired: true,
    defaultBlowbackImpulse: 4.0,
    railLengthM: 0.18,
    railPos: [0, 0.045, 0.036],
    underRailPos: [0, -0.0096, 0.455],
    underRailLengthM: 0.06,
    muzzlePos: [0, 0.03, 0.56],
    joints: [
      {
        id: 'joint_shotgun_pump',
        nodeName: 'Pump_Action',
        connectedNodeName: 'Receiver',
        semanticRole: 'pump_action',
        jointType: 'prismatic',
        axis: [2],
        limits: { min: -0.11, max: 0.0, stiffness: 3200, damping: 110 },
        drive: {
          type: 'linear',
          mode: 'force',
          positionTarget: 0.0,
          velocityTarget: 0.0,
          stiffness: 420,
          damping: 34,
        },
        massKg: 0.42,
        colliderShape: 'cylinder',
        colliderExtents: [0.024, 0.17, 0.024],
      },
      {
        id: 'joint_shotgun_bolt',
        nodeName: 'Slide_Blowback',
        connectedNodeName: 'Receiver',
        semanticRole: 'slide_blowback',
        jointType: 'prismatic',
        axis: [2],
        limits: { min: -0.095, max: 0.0, stiffness: 3800, damping: 110 },
        drive: {
          type: 'linear',
          mode: 'force',
          positionTarget: 0.0,
          velocityTarget: 0.0,
          stiffness: 520,
          damping: 32,
        },
        massKg: 0.28,
        colliderShape: 'box',
        colliderExtents: [0.026, 0.028, 0.11],
      },
      {
        id: 'joint_shotgun_loading_gate',
        nodeName: 'Chamber_Breech',
        connectedNodeName: 'Receiver',
        semanticRole: 'chamber_breech',
        jointType: 'revolute',
        axis: [0],
        limits: { min: 0.0, max: 0.68, stiffness: 480, damping: 20 },
        drive: {
          type: 'angular',
          mode: 'force',
          positionTarget: 0.0,
          velocityTarget: 0.0,
          stiffness: 220,
          damping: 18,
        },
        massKg: 0.035,
        colliderShape: 'box',
        colliderExtents: [0.022, 0.005, 0.068],
      },
      {
        id: 'joint_shotgun_hammer',
        nodeName: 'Hammer_Revolute',
        connectedNodeName: 'Receiver',
        semanticRole: 'hammer',
        jointType: 'revolute',
        axis: [0],
        limits: { min: 0.0, max: 0.62, stiffness: 520, damping: 18 },
        drive: {
          type: 'angular',
          mode: 'force',
          positionTarget: 0.0,
          velocityTarget: 0.0,
          stiffness: 380,
          damping: 16,
        },
        massKg: 0.05,
        colliderShape: 'box',
        colliderExtents: [0.012, 0.032, 0.02],
      },
      {
        id: 'joint_shotgun_trigger',
        nodeName: 'Trigger_Revolute',
        connectedNodeName: 'Receiver',
        semanticRole: 'trigger',
        jointType: 'revolute',
        axis: [0],
        limits: { min: 0.0, max: 0.36, stiffness: 480, damping: 14 },
        drive: {
          type: 'angular',
          mode: 'force',
          positionTarget: 0.0,
          velocityTarget: 0.0,
          stiffness: 88,
          damping: 1.9,
        },
        massKg: 0.024,
        colliderShape: 'box',
        colliderExtents: [0.009, 0.028, 0.014],
      },
      {
        id: 'joint_shotgun_lifter',
        nodeName: 'Magazine_Well',
        connectedNodeName: 'Receiver',
        semanticRole: 'magazine_well',
        jointType: 'prismatic',
        axis: [1],
        limits: { min: -0.14, max: 0.0, stiffness: 2000, damping: 65 },
        drive: {
          type: 'linear',
          mode: 'force',
          positionTarget: 0.0,
          velocityTarget: 0.0,
          stiffness: 380,
          damping: 26,
        },
        massKg: 0.18,
        colliderShape: 'box',
        colliderExtents: [0.026, 0.04, 0.08],
      },
    ],
    anchors: [
      { id: 'IK_Palm_Primary', label: 'Primary Palm', color: '#38bdf8', defaultLocalPos: [0, -0.068, -0.052], parentNode: 'Receiver' },
      { id: 'IK_Index_Trigger', label: 'Trigger Index', color: '#f43f5e', defaultLocalPos: [-0.008, -0.016, 0.004], parentNode: 'Trigger_Revolute' },
      { id: 'IK_Thumb_Safety', label: 'Thumb Safety', color: '#f59e0b', defaultLocalPos: [0.018, 0.01, -0.052], parentNode: 'Receiver' },
      { id: 'IK_Palm_Forend', label: 'Pump Forend', color: '#a855f7', defaultLocalPos: [0, -0.026, 0.0], parentNode: 'Pump_Action' },
      { id: 'Socket_Muzzle', label: 'Muzzle Socket', color: '#22c55e', defaultLocalPos: [0, 0.03, 0.568], parentNode: 'Receiver' },
      { id: 'Socket_Eject', label: 'Ejection Port', color: '#eab308', defaultLocalPos: [-0.024, 0.022, 0.065], parentNode: 'Receiver' },
    ],
  },

  smg: {
    id: 'smg',
    name: 'Compact SMG',
    shortName: 'Compact SMG',
    caliberLabel: '9×19mm',
    magCapacity: 30,
    fireRateHz: 13.5,
    manualCycleRequired: false,
    defaultBlowbackImpulse: 6.2,
    railLengthM: 0.21,
    railPos: [0, 0.062, 0.058],
    underRailPos: [0, -0.0002, 0.268],
    underRailLengthM: 0.11,
    muzzlePos: [0, 0.024, 0.39],
    joints: [
      {
        id: 'joint_smg_bolt',
        nodeName: 'Slide_Blowback',
        connectedNodeName: 'Receiver',
        semanticRole: 'slide_blowback',
        jointType: 'prismatic',
        axis: [2],
        limits: { min: -0.075, max: 0.0, stiffness: 4600, damping: 130 },
        drive: {
          type: 'linear',
          mode: 'force',
          positionTarget: 0.0,
          velocityTarget: 0.0,
          stiffness: 1120,
          damping: 36,
        },
        massKg: 0.44,
        colliderShape: 'box',
        colliderExtents: [0.028, 0.03, 0.115],
      },
      {
        id: 'joint_smg_feed_cover',
        nodeName: 'Chamber_Breech',
        connectedNodeName: 'Receiver',
        semanticRole: 'chamber_breech',
        jointType: 'revolute',
        axis: [0],
        limits: { min: 0.0, max: 0.78, stiffness: 520, damping: 24 },
        drive: {
          type: 'angular',
          mode: 'force',
          positionTarget: 0.0,
          velocityTarget: 0.0,
          stiffness: 220,
          damping: 22,
        },
        massKg: 0.16,
        colliderShape: 'box',
        colliderExtents: [0.042, 0.016, 0.19],
      },
      {
        id: 'joint_smg_hammer',
        nodeName: 'Hammer_Revolute',
        connectedNodeName: 'Receiver',
        semanticRole: 'hammer',
        jointType: 'revolute',
        axis: [0],
        limits: { min: 0.0, max: 0.48, stiffness: 540, damping: 16 },
        drive: {
          type: 'angular',
          mode: 'force',
          positionTarget: 0.0,
          velocityTarget: 0.0,
          stiffness: 460,
          damping: 18,
        },
        massKg: 0.04,
        colliderShape: 'box',
        colliderExtents: [0.012, 0.026, 0.02],
      },
      {
        id: 'joint_smg_trigger',
        nodeName: 'Trigger_Revolute',
        connectedNodeName: 'Receiver',
        semanticRole: 'trigger',
        jointType: 'revolute',
        axis: [0],
        limits: { min: 0.0, max: 0.36, stiffness: 500, damping: 14 },
        drive: {
          type: 'angular',
          mode: 'force',
          positionTarget: 0.0,
          velocityTarget: 0.0,
          stiffness: 88,
          damping: 1.9,
        },
        massKg: 0.024,
        colliderShape: 'box',
        colliderExtents: [0.009, 0.028, 0.014],
      },
      {
        id: 'joint_smg_mag',
        nodeName: 'Magazine_Well',
        connectedNodeName: 'Receiver',
        semanticRole: 'magazine_well',
        jointType: 'prismatic',
        axis: [1],
        limits: { min: -0.2, max: 0.0, stiffness: 2600, damping: 80 },
        drive: {
          type: 'linear',
          mode: 'force',
          positionTarget: 0.0,
          velocityTarget: 0.0,
          stiffness: 480,
          damping: 28,
        },
        massKg: 0.36,
        colliderShape: 'box',
        colliderExtents: [0.028, 0.185, 0.044],
      },
    ],
    anchors: [
      { id: 'IK_Palm_Primary', label: 'Primary Palm', color: '#38bdf8', defaultLocalPos: [0, -0.068, -0.052], parentNode: 'Receiver' },
      { id: 'IK_Index_Trigger', label: 'Trigger Index', color: '#f43f5e', defaultLocalPos: [-0.008, -0.016, 0.004], parentNode: 'Trigger_Revolute' },
      { id: 'IK_Thumb_Safety', label: 'Thumb Safety', color: '#f59e0b', defaultLocalPos: [0.022, 0.004, -0.048], parentNode: 'Receiver' },
      { id: 'IK_Palm_Forend', label: 'Forend Support', color: '#a855f7', defaultLocalPos: [0, -0.012, 0.235], parentNode: 'Receiver' },
      { id: 'Socket_Muzzle', label: 'Muzzle Socket', color: '#22c55e', defaultLocalPos: [0, 0.024, 0.398], parentNode: 'Receiver' },
      { id: 'Socket_Eject', label: 'Ejection Port', color: '#eab308', defaultLocalPos: [-0.024, 0.026, 0.082], parentNode: 'Receiver' },
    ],
  },

  'bolt-rifle': {
    id: 'bolt-rifle',
    name: 'Bolt-Action Rifle',
    shortName: 'Bolt-Action Rifle',
    caliberLabel: '7.62×51mm',
    magCapacity: 5,
    fireRateHz: 1.4,
    manualCycleRequired: true,
    defaultBlowbackImpulse: 4.5,
    railLengthM: 0.17,
    railPos: [0, 0.0405, 0.035],
    underRailPos: [0, -0.002, 0.35],
    underRailLengthM: 0.08,
    muzzlePos: [0, 0.024, 0.68],
    joints: [
      {
        id: 'joint_rifle_bolt',
        nodeName: 'Slide_Blowback',
        connectedNodeName: 'Receiver',
        semanticRole: 'slide_blowback',
        jointType: 'prismatic',
        axis: [2],
        limits: { min: -0.088, max: 0.0, stiffness: 3600, damping: 115 },
        drive: {
          type: 'linear',
          mode: 'force',
          positionTarget: 0.0,
          velocityTarget: 0.0,
          stiffness: 460,
          damping: 30,
        },
        massKg: 0.42,
        colliderShape: 'cylinder',
        colliderExtents: [0.011, 0.16, 0.011],
      },
      {
        id: 'joint_rifle_hammer',
        nodeName: 'Hammer_Revolute',
        connectedNodeName: 'Receiver',
        semanticRole: 'hammer',
        jointType: 'revolute',
        axis: [0],
        limits: { min: 0.0, max: 0.45, stiffness: 580, damping: 18 },
        drive: {
          type: 'angular',
          mode: 'force',
          positionTarget: 0.0,
          velocityTarget: 0.0,
          stiffness: 420,
          damping: 16,
        },
        massKg: 0.04,
        colliderShape: 'box',
        colliderExtents: [0.01, 0.022, 0.018],
      },
      {
        id: 'joint_rifle_trigger',
        nodeName: 'Trigger_Revolute',
        connectedNodeName: 'Receiver',
        semanticRole: 'trigger',
        jointType: 'revolute',
        axis: [0],
        limits: { min: 0.0, max: 0.36, stiffness: 520, damping: 14 },
        drive: {
          type: 'angular',
          mode: 'force',
          positionTarget: 0.0,
          velocityTarget: 0.0,
          stiffness: 88,
          damping: 1.9,
        },
        massKg: 0.024,
        colliderShape: 'box',
        colliderExtents: [0.009, 0.028, 0.014],
      },
      {
        id: 'joint_rifle_mag',
        nodeName: 'Magazine_Well',
        connectedNodeName: 'Receiver',
        semanticRole: 'magazine_well',
        jointType: 'prismatic',
        axis: [1],
        limits: { min: -0.16, max: 0.0, stiffness: 2400, damping: 75 },
        drive: {
          type: 'linear',
          mode: 'force',
          positionTarget: 0.0,
          velocityTarget: 0.0,
          stiffness: 440,
          damping: 26,
        },
        massKg: 0.26,
        colliderShape: 'box',
        colliderExtents: [0.024, 0.088, 0.068],
      },
    ],
    anchors: [
      { id: 'IK_Palm_Primary', label: 'Primary Palm', color: '#38bdf8', defaultLocalPos: [0, -0.068, -0.052], parentNode: 'Receiver' },
      { id: 'IK_Index_Trigger', label: 'Trigger Index', color: '#f43f5e', defaultLocalPos: [-0.008, -0.016, 0.004], parentNode: 'Trigger_Revolute' },
      { id: 'IK_Thumb_Safety', label: 'Thumb Safety', color: '#f59e0b', defaultLocalPos: [0.022, 0.018, -0.042], parentNode: 'Receiver' },
      { id: 'IK_Palm_Forend', label: 'Forend Support', color: '#a855f7', defaultLocalPos: [0, -0.012, 0.28], parentNode: 'Receiver' },
      { id: 'Socket_Muzzle', label: 'Muzzle Socket', color: '#22c55e', defaultLocalPos: [0, 0.024, 0.69], parentNode: 'Receiver' },
      { id: 'Socket_Eject', label: 'Ejection Port', color: '#eab308', defaultLocalPos: [-0.024, 0.028, 0.078], parentNode: 'Receiver' },
    ],
  },

  'rotary-gl': {
    id: 'rotary-gl',
    name: 'Rotary 40mm Launcher',
    shortName: 'Rotary 40mm Launcher',
    caliberLabel: '40mm Round',
    magCapacity: 6,
    fireRateHz: 2.6,
    manualCycleRequired: false,
    defaultBlowbackImpulse: 4.2,
    railLengthM: 0.19,
    railPos: [0, 0.118, 0.135],
    underRailPos: [0, 0.0528, 0.234],
    underRailLengthM: 0.1,
    muzzlePos: [0, 0.087, 0.345],
    joints: [
      {
        id: 'joint_rgl_drum',
        nodeName: 'Slide_Blowback',
        connectedNodeName: 'Chamber_Breech',
        semanticRole: 'slide_blowback',
        jointType: 'revolute',
        axis: [2],
        limits: { min: -6.2832, max: 6.2832, stiffness: 860, damping: 28 },
        drive: {
          type: 'angular',
          mode: 'force',
          positionTarget: 0.0,
          velocityTarget: 0.0,
          stiffness: 380,
          damping: 22,
        },
        massKg: 1.45,
        colliderShape: 'cylinder',
        colliderExtents: [0.056, 0.125, 0.056],
      },
      {
        id: 'joint_rgl_hinge',
        nodeName: 'Chamber_Breech',
        connectedNodeName: 'Receiver',
        semanticRole: 'chamber_breech',
        jointType: 'revolute',
        axis: [2],
        limits: { min: -1.38, max: 0.0, stiffness: 680, damping: 26 },
        drive: {
          type: 'angular',
          mode: 'force',
          positionTarget: 0.0,
          velocityTarget: 0.0,
          stiffness: 260,
          damping: 20,
        },
        massKg: 0.85,
        colliderShape: 'box',
        colliderExtents: [0.08, 0.1, 0.18],
      },
      {
        id: 'joint_rgl_hammer',
        nodeName: 'Hammer_Revolute',
        connectedNodeName: 'Receiver',
        semanticRole: 'hammer',
        jointType: 'revolute',
        axis: [0],
        limits: { min: 0.0, max: 0.56, stiffness: 580, damping: 18 },
        drive: {
          type: 'angular',
          mode: 'force',
          positionTarget: 0.0,
          velocityTarget: 0.0,
          stiffness: 420,
          damping: 16,
        },
        massKg: 0.06,
        colliderShape: 'box',
        colliderExtents: [0.014, 0.03, 0.022],
      },
      {
        id: 'joint_rgl_trigger',
        nodeName: 'Trigger_Revolute',
        connectedNodeName: 'Receiver',
        semanticRole: 'trigger',
        jointType: 'revolute',
        axis: [0],
        limits: { min: 0.0, max: 0.36, stiffness: 520, damping: 14 },
        drive: {
          type: 'angular',
          mode: 'force',
          positionTarget: 0.0,
          velocityTarget: 0.0,
          stiffness: 88,
          damping: 1.9,
        },
        massKg: 0.024,
        colliderShape: 'box',
        colliderExtents: [0.009, 0.028, 0.014],
      },
      {
        id: 'joint_rgl_canisters',
        nodeName: 'Magazine_Well',
        connectedNodeName: 'Chamber_Breech',
        semanticRole: 'magazine_well',
        jointType: 'prismatic',
        axis: [2],
        limits: { min: -0.085, max: 0.0, stiffness: 1800, damping: 60 },
        drive: {
          type: 'linear',
          mode: 'force',
          positionTarget: 0.0,
          velocityTarget: 0.0,
          stiffness: 380,
          damping: 26,
        },
        massKg: 0.95,
        colliderShape: 'cylinder',
        colliderExtents: [0.048, 0.09, 0.048],
      },
    ],
    anchors: [
      { id: 'IK_Palm_Primary', label: 'Primary Palm', color: '#38bdf8', defaultLocalPos: [0, -0.068, -0.052], parentNode: 'Receiver' },
      { id: 'IK_Index_Trigger', label: 'Trigger Index', color: '#f43f5e', defaultLocalPos: [0.008, -0.016, 0.004], parentNode: 'Trigger_Revolute' },
      { id: 'IK_Thumb_Safety', label: 'Thumb Safety', color: '#f59e0b', defaultLocalPos: [-0.022, 0.008, -0.048], parentNode: 'Receiver' },
      { id: 'IK_Palm_Forend', label: 'Forend Support', color: '#a855f7', defaultLocalPos: [0, 0.015, 0.245], parentNode: 'Receiver' },
      { id: 'Socket_Muzzle', label: 'Muzzle Socket', color: '#22c55e', defaultLocalPos: [0, 0.087, 0.355], parentNode: 'Receiver' },
      { id: 'Socket_Eject', label: 'Ejection Port', color: '#eab308', defaultLocalPos: [0.072, 0.056, 0.02], parentNode: 'Receiver' },
    ],
  },

  rpg: {
    id: 'rpg',
    name: 'Rocket Launcher',
    shortName: 'Rocket Launcher',
    caliberLabel: '85mm Rocket',
    magCapacity: 1,
    fireRateHz: 1.0,
    manualCycleRequired: false,
    defaultBlowbackImpulse: 3.4,
    railLengthM: 0.14,
    railPos: [0, 0.068, 0.14],
    underRailPos: [0, -0.006, 0.24],
    underRailLengthM: 0.09,
    muzzlePos: [0, 0.028, 0.4],
    joints: [
      {
        id: 'joint_rpg_breech',
        nodeName: 'Chamber_Breech',
        connectedNodeName: 'Receiver',
        semanticRole: 'chamber_breech',
        jointType: 'revolute',
        axis: [0],
        limits: { min: 0.0, max: 0.85, stiffness: 580, damping: 24 },
        drive: {
          type: 'angular',
          mode: 'force',
          positionTarget: 0.0,
          velocityTarget: 0.0,
          stiffness: 210,
          damping: 20,
        },
        massKg: 0.48,
        colliderShape: 'cylinder',
        colliderExtents: [0.036, 0.12, 0.036],
      },
      {
        id: 'joint_rpg_warhead_track',
        nodeName: 'Magazine_Well',
        connectedNodeName: 'Receiver',
        semanticRole: 'magazine_well',
        jointType: 'prismatic',
        axis: [2],
        limits: { min: -0.05, max: 0.22, stiffness: 1800, damping: 65 },
        drive: {
          type: 'linear',
          mode: 'force',
          positionTarget: 0.0,
          velocityTarget: 0.0,
          stiffness: 340,
          damping: 26,
        },
        massKg: 1.45,
        colliderShape: 'capsule',
        colliderExtents: [0.042, 0.28, 0.042],
      },
      {
        id: 'joint_rpg_hammer',
        nodeName: 'Hammer_Revolute',
        connectedNodeName: 'Receiver',
        semanticRole: 'hammer',
        jointType: 'revolute',
        axis: [0],
        limits: { min: 0.0, max: 0.52, stiffness: 520, damping: 18 },
        drive: {
          type: 'angular',
          mode: 'force',
          positionTarget: 0.0,
          velocityTarget: 0.0,
          stiffness: 390,
          damping: 16,
        },
        massKg: 0.06,
        colliderShape: 'box',
        colliderExtents: [0.014, 0.03, 0.02],
      },
      {
        id: 'joint_rpg_trigger',
        nodeName: 'Trigger_Revolute',
        connectedNodeName: 'Receiver',
        semanticRole: 'trigger',
        jointType: 'revolute',
        axis: [0],
        limits: { min: 0.0, max: 0.36, stiffness: 480, damping: 14 },
        drive: {
          type: 'angular',
          mode: 'force',
          positionTarget: 0.0,
          velocityTarget: 0.0,
          stiffness: 88,
          damping: 1.9,
        },
        massKg: 0.024,
        colliderShape: 'box',
        colliderExtents: [0.009, 0.028, 0.014],
      },
    ],
    anchors: [
      { id: 'IK_Palm_Primary', label: 'Primary Palm', color: '#38bdf8', defaultLocalPos: [0, -0.068, -0.052], parentNode: 'Receiver' },
      { id: 'IK_Index_Trigger', label: 'Trigger Index', color: '#f43f5e', defaultLocalPos: [-0.008, -0.016, 0.004], parentNode: 'Trigger_Revolute' },
      { id: 'IK_Thumb_Safety', label: 'Thumb Safety', color: '#f59e0b', defaultLocalPos: [0.018, 0.006, -0.05], parentNode: 'Receiver' },
      { id: 'IK_Palm_Forend', label: 'Forend Support', color: '#a855f7', defaultLocalPos: [0, -0.042, 0.14], parentNode: 'Receiver' },
      { id: 'Socket_Muzzle', label: 'Muzzle Socket', color: '#22c55e', defaultLocalPos: [0, 0.028, 0.42], parentNode: 'Receiver' },
      { id: 'Socket_Eject', label: 'Ejection Port', color: '#eab308', defaultLocalPos: [0, 0.028, -0.45], parentNode: 'Receiver' },
    ],
  },
};

export type WeaponCategoryId = 'handguns' | 'smgs' | 'rifles' | 'launchers';

export interface WeaponCatalogPreset {
  id: string;
  category: WeaponCategoryId;
  categoryLabel: string;
  name: string;
  caliber: string;
  archetypeId: WeaponArchetypeId;
  loadoutPatch: Partial<ModularLoadout>;
}

/**
 * Brandless modular catalog sharing a standard FCU and 21.2mm rail geometry.
 */
export const WEAPON_CATALOG: WeaponCatalogPreset[] = [
  // Sidearms
  {
    id: 'pistol-service',
    category: 'handguns',
    categoryLabel: 'Sidearms',
    name: 'Service Pistol',
    caliber: '9×19mm · 15rd',
    archetypeId: 'pistol',
    loadoutPatch: { pistolChassis: 'service-9', magazine: 'standard', optic: 'red-dot', muzzle: 'compensator' },
  },
  {
    id: 'pistol-subcompact',
    category: 'handguns',
    categoryLabel: 'Sidearms',
    name: 'Compact Pistol',
    caliber: '9×19mm · 10rd',
    archetypeId: 'pistol',
    loadoutPatch: { pistolChassis: 'subcompact-snub', magazine: 'standard', optic: 'iron', muzzle: 'standard' },
  },
  {
    id: 'pistol-handcannon',
    category: 'handguns',
    categoryLabel: 'Sidearms',
    name: 'Heavy Pistol',
    caliber: '.50 · 8rd',
    archetypeId: 'pistol',
    loadoutPatch: { pistolChassis: 'heavy-handcannon', magazine: 'standard', optic: 'red-dot', muzzle: 'standard' },
  },
  {
    id: 'revolver-snub',
    category: 'handguns',
    categoryLabel: 'Sidearms',
    name: 'Snub Revolver',
    caliber: '.38/.357 · 6-Cyl',
    archetypeId: 'revolver',
    loadoutPatch: { revolverChassis: 'snub-nose', optic: 'iron', muzzle: 'standard', underbarrel: 'none' },
  },
  {
    id: 'revolver-magnum',
    category: 'handguns',
    categoryLabel: 'Sidearms',
    name: 'Long Revolver',
    caliber: '.44 Mag · 8-Cyl',
    archetypeId: 'revolver',
    loadoutPatch: { revolverChassis: 'magnum-long', optic: 'red-dot', muzzle: 'standard', underbarrel: 'laser-lam', laserActive: true },
  },
  // Compact / SMG
  {
    id: 'smg-roller',
    category: 'smgs',
    categoryLabel: 'Compact / SMG',
    name: 'Compact SMG',
    caliber: '9×19mm · 30rd',
    archetypeId: 'smg',
    loadoutPatch: { smgChassis: 'mp5-roller', magazine: 'standard', optic: 'holographic', muzzle: 'suppressor' },
  },
  {
    id: 'smg-machine-pistol',
    category: 'smgs',
    categoryLabel: 'Compact / SMG',
    name: 'Machine Pistol',
    caliber: '9×19mm · 30rd',
    archetypeId: 'smg',
    loadoutPatch: { smgChassis: 'mac-ingram', magazine: 'extended', optic: 'red-dot', muzzle: 'suppressor' },
  },
  {
    id: 'smg-drum-mobster',
    category: 'smgs',
    categoryLabel: 'Compact / SMG',
    name: 'Drum SMG',
    caliber: '.45 ACP · 50rd Drum',
    archetypeId: 'smg',
    loadoutPatch: { smgChassis: 'thompson-1928', magazine: 'drum', optic: 'iron', muzzle: 'compensator' },
  },
  // Rifles & Shotguns
  {
    id: 'rifle-bolt-field',
    category: 'rifles',
    categoryLabel: 'Rifles & Shotguns',
    name: 'Field Bolt Rifle',
    caliber: '7.62×51mm · 5/8rd',
    archetypeId: 'bolt-rifle',
    loadoutPatch: { rifleChassis: 'field-walnut', magazine: 'standard', optic: 'zoom-scope', scopeZoom: 8, muzzle: 'standard' },
  },
  {
    id: 'rifle-bolt-precision',
    category: 'rifles',
    categoryLabel: 'Rifles & Shotguns',
    name: 'Marksman Rifle',
    caliber: '7.62×51mm · 8rd',
    archetypeId: 'bolt-rifle',
    loadoutPatch: { rifleChassis: 'precision-marksman', magazine: 'extended', optic: 'thermal-ir', muzzle: 'suppressor', underbarrel: 'laser-lam', laserActive: true },
  },
  {
    id: 'shotgun-trench',
    category: 'rifles',
    categoryLabel: 'Rifles & Shotguns',
    name: 'Pump Shotgun',
    caliber: '12-Gauge · 6rd',
    archetypeId: 'shotgun',
    loadoutPatch: { optic: 'red-dot', muzzle: 'standard', underbarrel: 'laser-lam', laserActive: true },
  },
  // Launchers
  {
    id: 'launcher-rotary-gl',
    category: 'launchers',
    categoryLabel: 'Launchers',
    name: 'Rotary 40mm Launcher',
    caliber: '40mm · 6-Cyl',
    archetypeId: 'rotary-gl',
    loadoutPatch: { optic: 'holographic', underbarrel: 'vertical-grip', muzzle: 'standard' },
  },
  {
    id: 'launcher-rpg',
    category: 'launchers',
    categoryLabel: 'Launchers',
    name: 'Rocket Launcher',
    caliber: '85mm Rocket · 1rd',
    archetypeId: 'rpg',
    loadoutPatch: { optic: 'iron', underbarrel: 'none' },
  },
];

export function resolveActivePresetLabel(
  archetypeId: WeaponArchetypeId,
  loadout: ModularLoadout
): string {
  if (archetypeId === 'pistol') {
    if (loadout.pistolChassis === 'subcompact-snub') return 'Compact Pistol';
    if (loadout.pistolChassis === 'heavy-handcannon') return 'Heavy Pistol';
    return 'Service Pistol';
  }
  if (archetypeId === 'revolver') {
    return loadout.revolverChassis === 'snub-nose' ? 'Snub Revolver' : 'Long Revolver';
  }
  if (archetypeId === 'smg') {
    if (loadout.smgChassis === 'mac-ingram') return 'Machine Pistol';
    if (loadout.smgChassis === 'thompson-1928') return 'Drum SMG';
    return 'Compact SMG';
  }
  if (archetypeId === 'bolt-rifle') {
    return loadout.rifleChassis === 'precision-marksman' ? 'Marksman Rifle' : 'Field Bolt Rifle';
  }
  if (archetypeId === 'rotary-gl') return 'Rotary 40mm Launcher';
  return WEAPON_ARCHETYPES[archetypeId].shortName;
}

export const DEFAULT_LOADOUT: ModularLoadout = {
  finish: 'parkerized',
  pistolChassis: 'service-9',
  revolverChassis: 'magnum-long',
  smgChassis: 'mp5-roller',
  rifleChassis: 'field-walnut',
  optic: 'red-dot',
  opticRailSlot: 0,
  scopeZoom: 8,
  thermalPalette: 'ironbow',
  muzzle: 'compensator',
  underbarrel: 'laser-lam',
  laserActive: true,
  magazine: 'standard',
  gripStyle: 'ergo-stippled',
  gripRakeDeg: 11,
  ammoType: 'tracer',
  shotgunLoad: 'slug',
  zeroDistanceM: 50,
  zeroElevationMoa: 0,
  zeroWindageMoa: 0,
  precisionSightIn: true,
};

export const DEFAULT_AMMO_CRAFTER: AmmoCrafterSpec = {
  payload: 'parabellum-9mm',
  radialSides: 20,
  caliberScale: 1.0,
  lengthScale: 1.0,
};

export interface ImportedRoleSpec {
  id: import('../types/physicsSchema').ImportedRoleId;
  shortLabel: string;
  canonicalNodeName: string;
  isDynamicJoint: boolean;
  defaultMassKg: number;
}

export const IMPORTED_ROLE_SPECS: ImportedRoleSpec[] = [
  { id: 'receiver_body', shortLabel: 'Receiver', canonicalNodeName: 'Receiver', isDynamicJoint: false, defaultMassKg: 0.65 },
  { id: 'slide_bolt', shortLabel: 'Slide / Bolt', canonicalNodeName: 'Slide_Blowback', isDynamicJoint: true, defaultMassKg: 0.34 },
  { id: 'pump_forend', shortLabel: 'Pump', canonicalNodeName: 'Pump_Action', isDynamicJoint: true, defaultMassKg: 0.38 },
  { id: 'trigger', shortLabel: 'Trigger', canonicalNodeName: 'Trigger_Revolute', isDynamicJoint: true, defaultMassKg: 0.024 },
  { id: 'magazine', shortLabel: 'Magazine', canonicalNodeName: 'Magazine_Well', isDynamicJoint: true, defaultMassKg: 0.24 },
  { id: 'hinged_door', shortLabel: 'Door / Hatch', canonicalNodeName: 'Door_Hinged', isDynamicJoint: true, defaultMassKg: 0.022 },
  { id: 'wheel_shapecast', shortLabel: 'Wheel (ShapeCast)', canonicalNodeName: 'Wheel_ShapeCast', isDynamicJoint: true, defaultMassKg: 12.0 },
  { id: 'bottom_rail', shortLabel: 'Bottom Rail', canonicalNodeName: 'Mount_BottomRail', isDynamicJoint: false, defaultMassKg: 0.045 },
  { id: 'top_rail', shortLabel: 'Top Rail', canonicalNodeName: 'Mount_TopOptic', isDynamicJoint: false, defaultMassKg: 0.055 },
  { id: 'muzzle', shortLabel: 'Muzzle / Socket', canonicalNodeName: 'Mount_Muzzle', isDynamicJoint: false, defaultMassKg: 0.06 },
  { id: 'grip', shortLabel: 'Grip / Handle', canonicalNodeName: 'Standard_GripAssembly', isDynamicJoint: false, defaultMassKg: 0.14 },
  { id: 'barrel', shortLabel: 'Barrel / Static', canonicalNodeName: 'Part_Static', isDynamicJoint: false, defaultMassKg: 0.18 },
];

export const DEFAULT_TUNING: PhysicsTuning = {
  stiffnessScale: 1.0,
  dampingScale: 1.0,
  blowbackImpulse: 5.4,
  timeScale: 1.0,
  simPaused: false,
  xrayReceiver: false,
  showIkAnchors: false,
  uvInspectMode: 'pbr',
  showBvhBounds: false,
  bvhDepth: 4,
  explodeMode: 'assembly',
  explodeAmount: 0,
  ammoRadialSides: 20,
};

export function getAllArchetypeJoints(archetypeId: WeaponArchetypeId, _loadout?: ModularLoadout) {
  const cfg = WEAPON_ARCHETYPES[archetypeId];
  const fcgJoints = [
    {
      id: `joint_${archetypeId}_trigger_bar`,
      nodeName: 'Trigger_TransferBar',
      connectedNodeName: 'Receiver',
      semanticRole: 'trigger_bar' as const,
      jointType: 'prismatic' as const,
      axis: [2] as [2],
      limits: { min: -0.007, max: 0.0, stiffness: 800, damping: 24 },
      drive: {
        type: 'linear' as const,
        mode: 'force' as const,
        positionTarget: 0.0,
        velocityTarget: 0.0,
        stiffness: 120,
        damping: 2.2,
      },
      massKg: 0.018,
      colliderShape: 'box' as const,
      colliderExtents: [0.003, 0.008, 0.068] as [number, number, number],
    },
    {
      id: `joint_${archetypeId}_sear`,
      nodeName: 'Sear_Revolute',
      connectedNodeName: 'Receiver',
      semanticRole: 'sear' as const,
      jointType: 'revolute' as const,
      axis: [0] as [0],
      limits: { min: -0.32, max: 0.0, stiffness: 650, damping: 18 },
      drive: {
        type: 'angular' as const,
        mode: 'force' as const,
        positionTarget: 0.0,
        velocityTarget: 0.0,
        stiffness: 110,
        damping: 1.8,
      },
      massKg: 0.014,
      colliderShape: 'box' as const,
      colliderExtents: [0.008, 0.012, 0.014] as [number, number, number],
    },
  ];
  return [...cfg.joints, ...fcgJoints];
}

export function computePrincipalInertiaDiagonal(
  massKg: number,
  extents: [number, number, number],
  shape: 'box' | 'cylinder' | 'capsule' = 'box'
): [number, number, number] {
  const [sx, sy, sz] = extents;
  if (shape === 'cylinder') {
    // KHR_implicit_shapes cylinder: Y-axis height = sy, radius = max(sx, sz) * 0.5
    const r = Math.max(1e-4, Math.max(sx, sz) * 0.5);
    const h = Math.max(1e-4, sy);
    const iAxis = 0.5 * massKg * r * r;
    const iPerp = (massKg / 12) * (3 * r * r + h * h);
    return [
      Number(Math.max(1e-6, iPerp).toFixed(6)),
      Number(Math.max(1e-6, iAxis).toFixed(6)),
      Number(Math.max(1e-6, iPerp).toFixed(6)),
    ];
  }
  if (shape === 'capsule') {
    // Exact solid capsule = cylinder (height h) + 2 hemispherical caps (radius r)
    const r = Math.max(1e-4, Math.max(sx, sz) * 0.5);
    const h = Math.max(0, sy - 2 * r);
    const vCyl = Math.PI * r * r * h;
    const vSph = (4 / 3) * Math.PI * r * r * r;
    const vTot = Math.max(1e-12, vCyl + vSph);
    const mCyl = massKg * (vCyl / vTot);
    const mSph = massKg * (vSph / vTot);
    const iAxis = 0.5 * mCyl * r * r + 0.4 * mSph * r * r;
    const iPerp =
      mCyl * (h * h / 12 + r * r / 4) +
      mSph * (0.4 * r * r + 0.5 * h * h + (3 / 8) * h * r);
    return [
      Number(Math.max(1e-6, iPerp).toFixed(6)),
      Number(Math.max(1e-6, iAxis).toFixed(6)),
      Number(Math.max(1e-6, iPerp).toFixed(6)),
    ];
  }
  const k = massKg / 12;
  return [
    Number(Math.max(1e-6, k * (sy * sy + sz * sz)).toFixed(6)),
    Number(Math.max(1e-6, k * (sx * sx + sz * sz)).toFixed(6)),
    Number(Math.max(1e-6, k * (sx * sx + sy * sy)).toFixed(6)),
  ];
}

export const RECEIVER_COLLIDER_SPECS: Record<
  WeaponArchetypeId,
  { massKg: number; size: [number, number, number] }
> = {
  pistol: { massKg: 0.42, size: [0.032, 0.145, 0.22] },
  revolver: { massKg: 0.92, size: [0.038, 0.145, 0.29] },
  shotgun: { massKg: 2.45, size: [0.044, 0.16, 0.85] },
  smg: { massKg: 1.85, size: [0.042, 0.18, 0.65] },
  'bolt-rifle': { massKg: 3.15, size: [0.046, 0.165, 1.02] },
  'rotary-gl': { massKg: 4.8, size: [0.12, 0.24, 0.72] },
  rpg: { massKg: 4.1, size: [0.095, 0.19, 0.85] },
};

export function buildKhr6DofJoint(params: {
  isLinear: boolean;
  activeAxis: 0 | 1 | 2;
  freeSpin?: boolean;
  min: number;
  max: number;
  limitStiffness: number;
  limitDamping: number;
  driveStiffness: number;
  driveDamping: number;
  positionTarget?: number;
  velocityTarget?: number;
  extras?: Record<string, unknown>;
}) {
  const { isLinear, activeAxis, freeSpin } = params;
  const otherTwo = ([0, 1, 2] as const).filter((ax) => ax !== activeAxis);
  const activeLimit = freeSpin
    ? null
    : isLinear
      ? {
          linearAxes: [activeAxis],
          min: params.min,
          max: params.max,
          stiffness: params.limitStiffness,
          damping: params.limitDamping,
        }
      : {
          angularAxes: [activeAxis],
          min: params.min,
          max: params.max,
          stiffness: params.limitStiffness,
          damping: params.limitDamping,
        };

  const limits = isLinear
    ? [
        ...(activeLimit ? [activeLimit] : []),
        { linearAxes: otherTwo, min: 0, max: 0 },
        { angularAxes: [0, 1, 2], min: 0, max: 0 },
      ]
    : [
        { linearAxes: [0, 1, 2], min: 0, max: 0 },
        ...(activeLimit ? [activeLimit] : []),
        { angularAxes: otherTwo, min: 0, max: 0 },
      ];

  return {
    limits,
    drives: freeSpin
      ? []
      : [
          {
            type: isLinear ? ('linear' as const) : ('angular' as const),
            mode: 'force' as const,
            axis: activeAxis,
            positionTarget: params.positionTarget ?? 0,
            velocityTarget: params.velocityTarget ?? 0,
            stiffness: params.driveStiffness,
            damping: params.driveDamping,
          },
        ],
    ...(params.extras ? { extras: params.extras } : {}),
  };
}

export function buildKhrPhysicsManifest(
  archetypeId: WeaponArchetypeId,
  tuning: PhysicsTuning,
  ikOffsets?: Partial<Record<IkAnchorId, [number, number, number]>>,
  loadout?: ModularLoadout,
  partOffsets?: Record<string, [number, number, number]>,
  customCadPart?: {
    name: string;
    outerZY: [number, number][];
    holesZY: [number, number][][];
    widthX: number;
    bevel: number;
    mode: string;
  } | null,
  forwardAxis: '+Z' | '-Z' = '+Z',
  partScales?: Record<string, [number, number, number]>
) {
  const cfg = WEAPON_ARCHETYPES[archetypeId];
  const allJoints = getAllArchetypeJoints(archetypeId, loadout);
  const recSpec = RECEIVER_COLLIDER_SPECS[archetypeId];

  const shapes = [
    ...allJoints.map((j) => {
      if (j.colliderShape === 'cylinder') {
        return {
          type: 'cylinder',
          cylinder: {
            height: Number(j.colliderExtents[1].toFixed(4)),
            radiusTop: Number(j.colliderExtents[0].toFixed(4)),
            radiusBottom: Number(j.colliderExtents[0].toFixed(4)),
          },
        };
      }
      if (j.colliderShape === 'capsule') {
        return {
          type: 'capsule',
          capsule: {
            height: Number(j.colliderExtents[1].toFixed(4)),
            radiusTop: Number(j.colliderExtents[0].toFixed(4)),
            radiusBottom: Number(j.colliderExtents[0].toFixed(4)),
          },
        };
      }
      return {
        type: 'box',
        box: {
          size: j.colliderExtents.map((v) => Number(v.toFixed(4))),
        },
      };
    }),
    {
      type: 'box',
      box: {
        size: recSpec.size,
      },
    },
  ];

  const physicsJoints = allJoints.map((j) =>
    buildKhr6DofJoint({
      isLinear: j.jointType === 'prismatic',
      activeAxis: j.axis[0],
      min: j.limits.min,
      max: j.limits.max,
      limitStiffness: Number((j.limits.stiffness * tuning.stiffnessScale).toFixed(2)),
      limitDamping: Number((j.limits.damping * tuning.dampingScale).toFixed(2)),
      driveStiffness: Number((j.drive.stiffness * tuning.stiffnessScale).toFixed(2)),
      driveDamping: Number((j.drive.damping * tuning.dampingScale).toFixed(2)),
      positionTarget: j.drive.positionTarget,
      velocityTarget: j.drive.velocityTarget,
      extras: {
        weaponRole: j.semanticRole,
        nodeName: j.nodeName,
        connectedNodeName: j.connectedNodeName,
      },
    })
  );

  const anchors = cfg.anchors.map((a) => ({
    node: a.id,
    parentNode: a.parentNode,
    translation: ikOffsets?.[a.id] ?? a.defaultLocalPos,
  }));

  return {
    asset: {
      generator: 'khr-armory (Three.js / R3F)',
      version: '2.0',
      extras: {
        coordinateConvention:
          forwardAxis === '-Z'
            ? '-Z_forward_+Y_up_+X_right_SI_meters_Godot_Blender_Unity'
            : '+Z_forward_+Y_up_+X_right_SI_meters_glTF_ThreeJS',
      },
    },
    extensionsUsed: ['KHR_physics_rigid_bodies', 'KHR_implicit_shapes'],
    extensions: {
      KHR_implicit_shapes: { shapes },
      KHR_physics_rigid_bodies: {
        physicsMaterials: [
          { name: 'MachinedSteel_4140', staticFriction: 0.42, dynamicFriction: 0.28, restitution: 0.22 },
          { name: 'CartridgeBrass_C260', staticFriction: 0.36, dynamicFriction: 0.24, restitution: 0.46 },
          { name: 'ReinforcedPolymer', staticFriction: 0.65, dynamicFriction: 0.5, restitution: 0.14 },
        ],
        collisionFilters: [
          { name: 'WeaponInternalMechanism', collisionSystems: ['weapon_rig'], notCollideWithSystems: ['weapon_rig'] },
          { name: 'EjectedDebris', collisionSystems: ['casings_and_mags'], collideWithSystems: ['world_static'] },
        ],
        physicsJoints,
      },
    },
    modularLoadout: loadout ?? DEFAULT_LOADOUT,
    extras: {
      userPartOffsets: partOffsets ?? {},
      userPartScales: partScales ?? {},
      customCadSketch2D: customCadPart ?? null,
    },
    nodeRoles: {
      Receiver: {
        extras: { weaponRole: 'receiver_root' },
        motion: {
          mass: recSpec.massKg,
          isKinematic: true,
          centerOfMass: [0, 0, 0],
          inertiaDiagonal: computePrincipalInertiaDiagonal(recSpec.massKg, recSpec.size),
        },
        collider: {
          geometry: { shape: allJoints.length },
          physicsMaterial: 0,
          collisionFilter: 0,
        },
      },
      ...Object.fromEntries(
        allJoints.map((j, idx) => [
          j.nodeName,
          {
            extras: { weaponRole: j.semanticRole },
            motion: {
              mass: j.massKg,
              isKinematic: false,
              centerOfMass: [0, 0, 0],
              inertiaDiagonal: computePrincipalInertiaDiagonal(
                j.massKg,
                j.colliderExtents,
                j.colliderShape
              ),
            },
            collider: { geometry: { shape: idx }, physicsMaterial: 0, collisionFilter: 0 },
            joint: { joint: idx, connectedNode: j.connectedNodeName, enableCollision: false },
          },
        ])
      ),
    },
    ikAndSockets: anchors,
  };
}
