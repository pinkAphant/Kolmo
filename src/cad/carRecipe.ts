export const CAR_YAML_RECIPE = `
kolmo: 1
name: FastbackSportCoupe
units: mm
params:
  wheelR:
    label: Wheel radius
    default: 320
    min: 280
    max: 380
    step: 5
    handle:
      position: ["trackHalf", "wheelR * 2", 1320]
      tangent: [0, 2, 0]
  trackHalf:
    label: Half track
    default: 780
    min: 700
    max: 880
    step: 10
    handle:
      position: ["trackHalf", "wheelR", -1320]
      tangent: [1, 0, 0]
aliases:
  color: paint
mats:
  paint: ["#e59a18", 0.30, 0.28]
  trim: ["#1c2026", 0.80, 0.08]
  glass: ["#22364a", 0.14, 0.12]
  headlamp: ["#f2f7ff", 0.12, 0.05]
  taillamp: ["#d92020", 0.20, 0.05]
extras:
  domain: garage
  tune: { engineHp: 310, maxRpm: 7200, drivetrain: RWD }
bodies:
  - id: Chassis
    mass: 1250
    friction: 0.72
    sockets:
      Socket_DriverSeat: [360, 480, -80]
      Socket_DriverExit: [1120, 320, -80]
      wheel_fl: { at: ["$trackHalf", "$wheelR", 1320], extras: { ecctrl: { steer: true, drive: false, radius: { $cad: wheelR, unit: m }, width: 0.23, travel: 0.18, springK: 26000, dampingC: 3200 } } }
      wheel_fr: { at: ["-$trackHalf", "$wheelR", 1320], extras: { ecctrl: { steer: true, drive: false, radius: { $cad: wheelR, unit: m }, width: 0.23, travel: 0.18, springK: 26000, dampingC: 3200 } } }
      wheel_rl: { at: ["$trackHalf", "$wheelR", -1320], extras: { ecctrl: { steer: false, drive: true, radius: { $cad: wheelR, unit: m }, width: 0.24, travel: 0.18, springK: 28000, dampingC: 3400 } } }
      wheel_rr: { at: ["-$trackHalf", "$wheelR", -1320], extras: { ecctrl: { steer: false, drive: true, radius: { $cad: wheelR, unit: m }, width: 0.24, travel: 0.18, springK: 28000, dampingC: 3400 } } }
    solids:
      - { name: FloorPan, box: [1460, 130, 3960], y0: 230, mat: trim }
      - { name: FrontClip, box: [1720, 390, 1280], at: [0, 555, 1340], mat: paint }
      - { name: RearClip, box: [1740, 420, 1320], at: [0, 570, -1340], mat: paint }
      - { name: CenterTub, box: [1380, 390, 1320], at: [0, 555, 0], mat: trim }
      - name: FastbackCabin
        width: 1420
        mat: paint
        sidePoly: [[-1360, 780], [660, 780], [220, 1290], [-680, 1290]]
      - name: CabinGlass
        width: 1436
        mat: glass
        sidePoly: [[-1220, 810], [580, 810], [190, 1255], [-640, 1255]]
      - { name: FrontBumper, box: [1680, 150, 140], at: [0, 390, 2036], mat: trim }
      - { name: RearBumper, box: [1700, 160, 140], at: [0, 400, -2056], mat: trim }
      - { name: DucktailSpoiler, box: [1520, 64, 150], at: [0, 796, -1930], rx: -18, mat: paint }
      - { name: GrilleBar, box: [780, 90, 32], at: [0, 490, 1986], mat: chrome }
      - { name: Headlamp, box: [260, 88, 36], at: [560, 540, 1986], mat: headlamp, mirror: x }
      - { name: Taillamp, box: [340, 96, 36], at: [560, 620, -2006], mat: taillamp, mirror: x }
      - { name: AeroMirror, box: [190, 68, 86], at: [795, 825, 480], mat: paint, mirror: x }
      - { name: ExhaustTip, cyl: [38, 160], at: [480, 355, -2030], rx: 90, mat: chrome, mirror: x }
      - { name: AxleFront, cyl: [44, "trackHalf * 2"], at: [0, "$wheelR", 1320], rz: 90, mat: steel }
      - { name: AxleRear, cyl: [44, "trackHalf * 2"], at: [0, "$wheelR", -1320], rz: 90, mat: steel }
      - { name: TireF, cyl: ["$wheelR", 230], at: ["$trackHalf", "$wheelR", 1320], rz: 90, mat: rubber, mirror: x }
      - { name: TireR, cyl: ["$wheelR", 240], at: ["$trackHalf", "$wheelR", -1320], rz: 90, mat: rubber, mirror: x }
      - { name: RimF, annulus: [430, 150, 242, 12], at: ["$trackHalf", "$wheelR", 1320], rz: 90, mat: chrome, mirror: x }
      - { name: RimR, annulus: [430, 150, 252, 12], at: ["$trackHalf", "$wheelR", -1320], rz: 90, mat: chrome, mirror: x }
  - id: Hood
    mass: 18
    solids:
      - { name: HoodPanel, box: [1480, 36, 1180], at: [0, 770, 1300], mat: paint }
    joint:
      parent: Chassis
      kind: revolute
      seam: [Hood, HoodPanel, ["-z", "-y"], "+y"]
      rangeDeg: [0, 65]
      latchNm: 18
      damping: 2.5
      breakaway: { forceN: 3800, torqueNm: 850 }
  - id: DoorL
    mass: 24
    solids:
      - { name: DoorSlabL, box: [130, 380, 1240], at: [754, 560, -10], mat: paint }
    joint:
      parent: Chassis
      kind: revolute
      seam: [DoorL, DoorSlabL, ["+z", "-x"], "+x"]
      rangeDeg: [0, 68]
      latchNm: 14
      damping: 2.0
      breakaway: { forceN: 3400, torqueNm: 760 }
  - id: DoorR
    mass: 24
    solids:
      - { name: DoorSlabR, box: [130, 380, 1240], at: [-754, 560, -10], mat: paint }
    joint:
      parent: Chassis
      kind: revolute
      seam: [DoorR, DoorSlabR, ["+z", "+x"], "-x"]
      rangeDeg: [0, 68]
      latchNm: 14
      damping: 2.0
      breakaway: { forceN: 3400, torqueNm: 760 }
`;
