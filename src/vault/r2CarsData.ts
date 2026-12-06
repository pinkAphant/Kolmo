export type R2CarDrive = "RWD" | "AWD" | "FWD";
export type R2CarCategory =
    | "90s JDM / Drift"
    | "Classic / Vintage"
    | "Hypercar / Prototype"
    | "Muscle"
    | "Open-Wheel / Kart"
    | "Rally / Hot Hatch"
    | "SUV / Pickup / Off-Road"
    | "Sedan / Wagon"
    | "Sports Coupe / Roadster"
    | "Supercar / Track";

export const LIVE_R2_UPLOADED_CAR_KEYS: ReadonlySet<string> = new Set(["cars/lexus_is300.glb","cars/nissan_silvia_s15.glb","cars/nissan_skyline_r34.glb","cars/toyota_supra_a80.glb","cars/kolmogorov_hatchback.glb","cars/crotch_rocket.glb","cars/starfox_rocket.glb"]);

export interface R2CarEntry {
    readonly key: string;
    readonly name: string;
    readonly year: number;
    readonly category: R2CarCategory;
    readonly drive: R2CarDrive;
    readonly powertrain: string;
    readonly massKg: number;
    readonly hp: number;
    readonly ecctrlHp: number;
    readonly torqueNm: number;
    readonly maxRpm: number;
    readonly lengthM: number;
    readonly wheelbaseM: number;
    readonly tirePreset: string;
    readonly glbId: string;
    readonly r2Key: string;
    readonly r2Uploaded: boolean;
    readonly triangles: number;
    readonly gene: number;
    readonly tuneByte: number;
}

const CATS: readonly R2CarCategory[] = ["90s JDM / Drift","Classic / Vintage","Hypercar / Prototype","Muscle","Open-Wheel / Kart","Rally / Hot Hatch","SUV / Pickup / Off-Road","Sedan / Wagon","Sports Coupe / Roadster","Supercar / Track"];
const DRIVES: readonly R2CarDrive[] = ["RWD", "AWD", "FWD"];
const PWRS = ["NA Petrol","Turbo Petrol","Electric PMSM","Supercharged Petrol","Turbo Diesel","Hybrid","Jet Hybrid"] as const;
const TIRES = ["street_drift_90s","touring_street","offroad_6x6_at","hypercar_dry","gravel_rally"] as const;

type CompactCarRow = readonly [
    string, string, number, number, number, number,
    number, number, number, number, number, number, number,
    number, string, string, number, number, number,
];

function hydrate(rows: readonly CompactCarRow[]): readonly R2CarEntry[] {
    return Object.freeze(
        rows.map((r) => {
            const r2Key = r[15] || `cars/${r[0]}.glb`;
            return Object.freeze({
                key: r[0],
                name: r[1],
                year: r[2],
                category: CATS[r[3]]!,
                drive: DRIVES[r[4]]!,
                powertrain: PWRS[r[5]]!,
                massKg: r[6],
                hp: r[7],
                ecctrlHp: r[8],
                torqueNm: r[9],
                maxRpm: r[10],
                lengthM: r[11],
                wheelbaseM: r[12],
                tirePreset: TIRES[r[13]]!,
                glbId: r[14],
                r2Key,
                r2Uploaded: LIVE_R2_UPLOADED_CAR_KEYS.has(r2Key),
                triangles: r[16],
                gene: r[17],
                tuneByte: r[18],
            });
        }),
    );
}

export const R2_CAR_CATALOG: readonly R2CarEntry[] = hydrate([
    ["lexus_is_300_xe10_nfsmw_2004","Lexus IS 300 (XE10) NFSMW",2004,0,0,0,1475,215,268.9,295,6400,4.485,2.67,0,"3bf3acd29f7948cd817b6a43923d07cc","cars/lexus_is300.glb",25233,1357231297,20],
    ["nissan_350z_z33_custom_2003","Nissan 350Z (Z33) Custom",2003,0,0,0,1450,287,348.7,371,6600,4.31,2.65,0,"3f31920c10a546b3955ba311b9c6ded6","",58418,1357231297,20],
    ["nissan_silvia_s15_drift_car_1999","Nissan Silvia (S15) Drift Car",1999,0,0,1,1200,450,555.4,520,7500,4.445,2.525,0,"bf841e790a1743fc950657d4db29353e","cars/nissan_silvia_s15.glb",14231,1357231281,22],
    ["nissan_silvia_k_s_s13_drift_1991","Nissan Silvia K's (S13) Drift",1991,0,0,1,1170,250,331.1,310,7500,4.47,2.475,0,"e6264e6942954975a65e4b4ccec2508e","",1270,1357231329,22],
    ["nissan_silvia_s15_spec_r_custom_time_attack_drift_widebody_aero_1999","Nissan Silvia S15 Spec-R (Custom Time Attack / Drift Widebody-Aero)",1999,0,0,1,1200,380,477.6,430,7800,4.45,2.525,0,"6534994bf1cf4f28846424479e41570d","",151000,1357231281,22],
    ["nissan_silvia_spec_r_s15_rocket_bunny_2000","Nissan Silvia Spec-R (S15) Rocket Bunny",2000,0,0,1,1240,250,293.7,275,7500,4.445,2.525,0,"16eaf7d9336b4a23a6255414a81adab7","",8416,1357231273,22],
    ["nissan_skyline_gt_r_r34_eddie_nfsu_edition_1999","Nissan Skyline GT-R (R34) (Eddie NFSU Edition)",1999,0,1,1,1560,320,446.6,392,8000,4.6,2.665,0,"0a83b0a01d304ab2b8653dbe97afb69a","cars/nissan_skyline_r34.glb",36404,1357231773,54],
    ["nissan_skyline_gt_r_r34_eddie_s_custom_1999","Nissan Skyline GT-R (R34) Eddie's Custom",1999,0,1,1,1540,420,546.9,480,8000,4.6,2.665,0,"d66341be20c54ac982dbc24c1a6a492a","cars/nissan_skyline_r34.glb",36404,1357231781,54],
    ["toyota_supra_rz_a80_1994","Toyota Supra RZ (A80)",1994,0,0,1,1510,320,417.4,431,6800,4.52,2.55,0,"48d41b9edeb44def903b6930333c7699","cars/toyota_supra_a80.glb",59482,1357231313,22],
    ["toyota_supra_turbo_a80_mk4_1994","Toyota Supra Turbo (A80 / Mk4)",1994,0,0,1,1550,320,413.5,427,6800,4.515,2.55,0,"708b5014d7b34ed781878932a23dbf1b","cars/toyota_supra_a80.glb",273158,1357231321,22],
    ["1934_ford_model_40_roadster_hot_rod_1934","1934 Ford Model 40 Roadster Hot Rod",1934,1,0,0,1180,300,329,420,5500,4.24,2.845,1,"0649fdcb431c41a0ac2529940f86c7a1","",198944,283489465,16],
    ["argyll_12_hp_1910","Argyll 12 HP",1910,1,0,0,900,24,29.8,95,2200,3.8,2.64,1,"3e638da2bcc2461f9130db32c924f180","",1720416,283488929,16],
    ["bamby_microcar_1983","Bamby Microcar",1983,1,0,0,135,3.5,4.2,4.5,6500,1.78,1.25,1,"378d0cabc6a34e339640721bd7c73a42","",19955,283488409,16],
    ["citroen_2cv6_1976","Citroen 2CV6",1976,1,2,0,600,29,31.9,39,5750,3.83,2.4,1,"35bf247a88ce49c2a2be1af65279e374","",116959,283488907,32],
    ["fiat_500_nuova_500_low_poly_1957","Fiat 500 (Nuova 500) Low Poly",1957,1,0,0,470,15,18.3,28,4600,2.97,1.84,1,"55f16de75dba4bf7adce3e1ff5bdfa46","",2136,283488441,16],
    ["ford_model_a_coupe_1930","Ford Model A Coupe",1930,1,0,0,1030,40,74.3,174,3000,4.19,2.63,1,"9e3c7a51cd8248febdf8a12a9b5f2af6","",138597,283489521,16],
    ["gaz_fai_m_armored_car_1938","GAZ FAI-M Armored Car",1938,1,0,0,2000,50,77.5,170,3200,4.1,2.845,2,"ed4d1dca8ddd4801bf4fa86c30a6fac7","",145318,283489017,80],
    ["garford_model_g_town_car_1909","Garford Model G Town Car",1909,1,0,0,1450,40,62.7,220,2000,4.3,2.98,1,"96d752d6a5d745778ca0376552768ff4","",60748,283489409,16],
    ["le_zebre_type_c_1913","Le Zebre Type C",1913,1,0,0,580,12,15.4,45,2400,3.1,2.15,1,"e3eb2ca3aab649d6bdf4e3355fac97f3","",128695,283488481,16],
    ["mercedes_benz_300_sl_gullwing_w198_khyzyl_saleem_custom_1955","Mercedes-Benz 300 SL Gullwing (W198) Khyzyl Saleem Custom",1955,1,0,0,1295,215,235,275,6000,4.52,2.4,1,"ec042ced12384aa6924f44c7876a8faf","",85409,283489529,16],
    ["renault_4_r4_gtl_1980","Renault 4 (R4) GTL",1980,1,2,0,720,34,52.7,74,5000,3.67,2.42,1,"89dbf73cd4bc4a068bf7b0727d8c09a1","",6832,1357230243,32],
    ["volkswagen_beetle_type_1_fusca_1300_1500_era_1966_1970s_benchmark_1966","Volkswagen Beetle (Type 1 / Fusca 1300-1500 era; 1966-1970s benchmark)",1966,1,0,0,780,50,62.7,100,4400,4.07,2.4,1,"208d633e262a4e3bb94599ea25042d4d","",100016,283488961,16],
    ["volkswagen_beetle_type_1_vochol_huichol_art_car_1990","Volkswagen Beetle Type 1 (Vochol Huichol Art Car)",1990,1,0,0,820,46,64.2,98,4600,4.08,2.4,1,"c5a28c613f5b41e787f411c9108dde7c","",341936,283488897,16],
    ["bugatti_veyron_16_4_2006","Bugatti Veyron 16.4",2006,2,1,1,1888,1001,1174.9,1250,6600,4.462,2.71,3,"8dd45092d0d34a398d1c0d8b1591a0f2","",59781,283489605,186],
    ["bugatti_veyron_16_4_grand_sport_2009","Bugatti Veyron 16.4 Grand Sport",2009,2,1,1,1990,1001,1157.1,1250,6500,4.462,2.71,3,"122b9a58bc434a7dbec84ad0676a87f4","",63490,283489661,186],
    ["chaparral_2j_can_am_1970","Chaparral 2J Can-Am",1970,2,0,0,821,680,877.2,880,7000,3.96,2.31,3,"6a98c08d4b73488baf05eca19e93d3cf","",570093,283489097,152],
    ["ford_gt40_mk_i_1966","Ford GT40 Mk I",1966,2,0,0,1050,380,443.6,445,7000,4.064,2.413,3,"c254e045aab6488e9d617ea5e14fd773","",114476,1357230865,152],
    ["mclaren_senna_2019","McLaren Senna",2019,2,0,1,1309,789,968.4,800,8500,4.744,2.67,3,"ec0ba96dd6c14eaaac88c1e0676a0a62","",1184647,283490169,154],
    ["volkswagen_id_r_pikes_peak_2018","Volkswagen ID.R Pikes Peak",2018,2,1,2,1100,680,1481.1,650,16000,5.2,2.85,3,"109ed75bc4df4400a308cbff7cc70f6d","",111185,283490573,187],
    ["ford_mustang_gt_s550_2016","Ford Mustang GT (S550)",2016,3,0,0,1685,435,540.3,542,7000,4.784,2.72,1,"c1ac2337672e4616bcb006876c6de599","",146953,1357231761,16],
    ["holden_lj_torana_gtr_xu_1_1972_hdt_28c_1972","Holden LJ Torana GTR XU-1 (1972 HDT #28C)",1972,3,0,0,990,230,259.2,280,6500,4.39,2.54,1,"a68b49030ac74b3fbd7425407baed09b","",4945,1357231337,16],
    ["ferrari_375_f1_1951","Ferrari 375 F1",1951,4,0,0,750,350,416.5,390,7500,3.94,2.32,1,"9c0fe3afda4a4bbeb66e482f79c1e070","",29137,283488897,16],
    ["ferrari_dino_256_f1_1959","Ferrari Dino 256 F1",1959,4,0,0,560,290,333.2,260,9000,4.04,2.22,3,"6120ce6f49174414b981b183b815db98","",240582,283488913,147],
    ["ferrari_f2001_2001","Ferrari F2001",2001,4,0,0,600,825,897.2,350,18000,4.445,3.01,3,"81e6de082e364b6985346657c9b2a096","",110217,283489465,147],
    ["lancia_d50_1954","Lancia D50",1954,4,0,0,620,260,308.7,255,8500,3.57,2.28,1,"454ed3d581ac4f929ff34022afa4c662","",17540,283488385,19],
    ["abarth_500_assetto_corse_2009","Abarth 500 Assetto Corse",2009,5,2,1,970,190,277.7,300,6500,3.66,2.3,3,"18d603a1f4b149d1b232563eba466a8a","",141207,1357230323,162],
    ["audi_sport_quattro_s1_e2_1985","Audi Sport Quattro S1 E2",1985,5,1,1,1090,530,546.9,480,8000,4.24,2.224,4,"8d6665b23801431caa03ebbf8c8dfd13","",555432,1357231277,242],
    ["fiat_uno_turbo_i_e_mk1_rally_1985","Fiat Uno Turbo i.e. (Mk1) Rally",1985,5,2,1,845,105,136.1,147,6500,3.64,2.36,4,"d9f4807850a34eb08ae635412dc5b3ea","",263290,1357230219,226],
    ["ford_escort_rs_cosworth_group_a_rally_1994","Ford Escort RS Cosworth Group A Rally",1994,5,1,1,1230,300,480.6,450,7500,4.211,2.551,4,"0748fb88502146788ab627e35401c13e","",347245,1357231261,242],
    ["honda_civic_type_r_ek9_rocket_bunny_1997","Honda Civic Type R (EK9) Rocket Bunny",1997,5,2,0,1070,185,191.4,160,8400,4.18,2.62,1,"5e1fc505532240d7a6f48d013bd09d0f","",196364,1357231299,35],
    ["lancia_037_rally_group_b_1983","Lancia 037 Rally (Group B)",1983,5,0,3,960,305,341.8,300,8000,3.915,2.44,4,"97629bcffa3442e08e094e93093d3676","",23388,1357230761,211],
    ["mini_cooper_r50_2004","MINI Cooper (R50)",2004,5,2,0,1125,115,144.3,149,6800,3.63,2.47,1,"b0cdeef47b9c4602b3c54f7cbe37f61e","",72779,1357230219,32],
    ["mitsubishi_lancer_evolution_vi_wrc_1999","Mitsubishi Lancer Evolution VI WRC",1999,5,1,1,1230,300,544.7,510,7500,4.35,2.51,4,"9599f1489f71468ba1c057724b0a167b","",5414,1357231357,242],
    ["mitsubishi_lancer_evolution_viii_nfs_most_wanted_edition_2004","Mitsubishi Lancer Evolution VIII (NFS Most Wanted Edition)",2004,5,1,1,1410,276,390.8,392,7000,4.49,2.625,0,"d0c64b4957d546cb99be983f656bdcce","",58004,1357231301,50],
    ["peugeot_206_wrc_2001","Peugeot 206 WRC",2001,5,1,1,1230,300,571.4,535,7500,4.005,2.468,4,"33657ac0e044493daf495d45424ead7a","",3108,1357230765,242],
    ["subaru_impreza_22b_sti_gc8_rally_1998","Subaru Impreza 22B STi (GC8) Rally",1998,5,1,1,1270,280,408.4,363,7900,4.365,2.52,4,"5a134fe54c3140b093c0660e63f0880e","",23304,1357231357,242],
    ["subaru_impreza_wrc2001_gd_10_makinen_lindstrom_2002_monte_carlo_photogrammetry_model_with_base_plate_2002","Subaru Impreza WRC2001 (GD #10 Makinen/Lindstrom 2002 Monte Carlo Photogrammetry Model with Base Plate)",2002,5,1,1,1230,300,588.2,590,7000,4.405,2.535,4,"d3a710c5335543ddb7dd96e29015362e","",1090842,1357231357,242],
    ["subaru_impreza_wrc2004_gd_blobeye_2004","Subaru Impreza WRC2004 (GD Blobeye)",2004,5,1,1,1230,300,578.2,580,7000,4.415,2.535,4,"9424c015eab74a59841f78018024e016","",101844,1357231309,242],
    ["subaru_impreza_wrc98_gc8_1998","Subaru Impreza WRC98 (GC8)",1998,5,1,1,1230,300,502,470,7500,4.34,2.52,4,"7fb4298d5d8f4185b25bb2c43d7f3787","",139218,1357231277,242],
    ["toyota_celica_gt_four_st185_wrc_1993","Toyota Celica GT-Four (ST185) WRC",1993,5,1,1,1200,300,491.3,460,7500,4.41,2.525,4,"0cf4c7e293a1416ebda862227870f1fd","",3062,1357231285,242],
    ["volkswagen_golf_gti_mk5_nfs_most_wanted_sonny_edition_2005","Volkswagen Golf GTI (Mk5) NFS Most Wanted Sonny Edition",2005,5,2,1,1340,200,271.1,280,6800,4.22,2.58,1,"e0544293ddf14ce28147160be6b22d30","",85276,1357231347,34],
    ["am_general_hmmwv_m1025a2_slantback_humvee_1995","AM General HMMWV M1025A2 Slantback (Humvee)",1995,6,1,4,3200,190,249.4,515,3400,4.57,3.3,2,"8e8daba4147d4ed3b47d48733b4b5c36","",17164,1692776420,114],
    ["brabus_b63s_700_6x6_mercedes_benz_g_63_amg_6x6_2014","Brabus B63S-700 6x6 (Mercedes-Benz G 63 AMG 6x6)",2014,6,1,1,3850,690,861.3,960,6300,5.88,3.67,2,"5921d829f1bd412eb07296ecb7cac372","",665672,1692777868,114],
    ["chevrolet_s10_dakar_t1_rally_raid_2018","Chevrolet S10 Dakar T1 Rally Raid",2018,6,1,0,1950,380,518.4,560,6500,4.65,2.95,2,"d02fc474b9334159875e7f81a3f477d3","",17440,1692776420,113],
    ["jeep_cherokee_xj_1999","Jeep Cherokee (XJ)",1999,6,1,0,1600,190,228,305,5250,4.26,2.58,2,"9cc9a05813d84282bee8cfd91fe6e03e","",99559,1692775828,113],
    ["willys_mb_jeep_1943","Willys MB Jeep",1943,6,1,0,1060,60,80.9,142,4000,3.36,2.032,2,"3e624e2fb26e4bc48f9532f6f2b2a73b","",7400,1692774900,113],
    ["lada_granta_sport_cup_race_2014","Lada Granta Sport Cup Race",2014,7,2,1,1150,260,352.5,330,7500,4.26,2.476,3,"0ce1420f5d3045bfbbfc7e3683761e1e","",39949,283489459,162],
    ["peugeot_307_sedan_2_0_2008","Peugeot 307 Sedan 2.0",2008,7,2,0,1320,147,185.1,200,6500,4.481,2.612,1,"b56b7c237d5a4204ba117360617a43b5","",23148,283489499,32],
    ["smart_fortwo_coupe_w451_2008","Smart Fortwo Coupe (W451)",2008,7,0,0,750,71,85.2,92,6500,2.695,1.867,1,"25c6874d173a4f6ca63e150bbd505686","",13432,283488393,16],
    ["chevrolet_corvette_c6_police_interceptor_2006","Chevrolet Corvette C6 Police Interceptor",2006,8,0,0,1520,400,501.7,542,6500,4.435,2.685,3,"0b3ed14127224411bb1c7be793ccfba6","",67318,283489489,144],
    ["datsun_240z_s30_custom_1971","Datsun 240Z (S30) Custom",1971,8,0,0,1045,151,197.4,198,7000,4.14,2.31,0,"8c5b991b4c0a4bfcb13e0eea894343b1","",9916,283489017,16],
    ["delorean_dmc_12_time_machine_1981","DeLorean DMC-12 Time Machine",1981,8,0,0,1233,130,191.6,207,6500,4.216,2.413,1,"f7b3464817774d54822c58cfe354c477","",1704,283489449,16],
    ["mitsubishi_eclipse_gt_4g_nfs_most_wanted_big_lou_2006","Mitsubishi Eclipse GT (4G, NFS Most Wanted 'Big Lou')",2006,8,2,0,1575,263,326.8,353,6500,4.565,2.575,1,"7bcf8626eaca40e592ffd0aed08aa30b","",40031,1357231819,32],
    ["nissan_350z_z33_2005","Nissan 350Z (Z33)",2005,8,0,0,1465,287,348.7,371,6600,4.31,2.65,0,"18c081f765854d249bb8dc580a1e9f7c","",64793,283489521,16],
    ["nissan_350z_custom_widebody_z33_2006","Nissan 350Z Custom Widebody (Z33)",2006,8,0,0,1515,306,387.7,363,7500,4.315,2.65,0,"5773656a849f4af2a965bfe2c9bc2539","",5480,1357231313,16],
    ["nissan_fairlady_z_z33_5zigen_drift_2004","Nissan Fairlady Z (Z33) 5ZIGEN Drift",2004,8,0,0,1450,300,373.8,375,7000,4.315,2.65,0,"08d237ffee3d4898b000ae0878a15a5a","",227173,1357231345,16],
    ["porsche_911_carrera_991_1_2012","Porsche 911 Carrera (991.1)",2012,8,0,0,1415,350,433.2,390,7800,4.49,2.45,3,"46fff6b2667f4a67b7a48d69dcb06adb","",637401,283489529,147],
    ["porsche_911_carrera_4s_991_1_graffiti_2013","Porsche 911 Carrera 4S (991.1) Graffiti",2013,8,1,0,1465,400,488.7,440,7800,4.49,2.45,3,"31ee425d76714cc28045e428f4315782","",855228,283489501,179],
    ["porsche_944_turbo_custom_the_rambulance_1986","Porsche 944 Turbo (Custom 'The Rambulance')",1986,8,0,1,1350,220,305.5,330,6500,4.23,2.4,1,"8dc3426ed4bd4340bc2f628b8c0f2472","",1289386,283489505,18],
    ["audi_90_quattro_imsa_gto_1989","Audi 90 quattro IMSA GTO",1989,9,1,1,1206,720,820.3,720,8000,4.48,2.538,3,"3c21f5beb34345bc834227d708e4d830","",199746,1357231429,186],
    ["audi_r8_4_2_fsi_quattro_type_42_2008","Audi R8 4.2 FSI Quattro (Type 42)",2008,9,1,0,1560,420,505.2,430,8250,4.43,2.65,3,"ddefe4474c2243528784d43e7daf2e7e","",868884,283489645,187],
    ["bmw_3_0_csl_hommage_r_2015","BMW 3.0 CSL Hommage R",2015,9,0,5,1350,500,694.2,650,7500,5,2.81,3,"5345d37be48c4202b25ba2e2b5a8540e","",34037,283490673,152],
    ["bmw_m3_gt2_e92_barnfind_2009","BMW M3 GT2 (E92) Barnfind",2009,9,0,0,1245,485,605.2,500,8500,4.72,2.761,3,"550c4113c2a34b0693e9ee6e7773d840","",1040706,1357231913,155],
    ["bmw_m3_gtr_e46_race_car_2001","BMW M3 GTR (E46) Race Car",2001,9,0,0,1120,450,546.9,480,8000,4.617,2.731,3,"25bb95639bee4e2aa5c4f7a7e7f36b38","",17000,1357231905,155],
    ["chevrolet_corvette_c6_webster_nfsmw_edition_2005","Chevrolet Corvette C6 (Webster NFSMW Edition)",2005,9,0,0,1442,400,501.7,542,6500,4.435,2.685,3,"092e7fd1b6a248be9b4a0a457bff3dda","",55319,283489633,152],
    ["chevrolet_impala_nascar_sprint_cup_39_u_s_army_2011","Chevrolet Impala NASCAR Sprint Cup (#39 U.S. Army)",2011,9,0,0,1565,850,922.8,720,9000,5.036,2.794,3,"b6db59bd7f10424eae54c71d19663a65","",3528,283490585,155],
    ["ford_zakspeed_capri_turbo_group_5_1981","Ford Zakspeed Capri Turbo Group 5",1981,9,0,1,860,550,628,490,9000,4.92,2.563,3,"a8821371a98a4ccbad0beee12fd4f3e9","",220153,283490633,154],
    ["lamborghini_aventador_lp_700_4_2012","Lamborghini Aventador LP 700-4",2012,9,1,0,1730,691,835.2,690,8500,4.78,2.7,3,"d15b3e6d7ca548c3b3705d29db16a412","",188778,283490061,187],
    ["lamborghini_aventador_svj_2019","Lamborghini Aventador SVJ",2019,9,1,0,1720,759,871.5,720,8500,4.943,2.7,3,"1a64d62a328b400b836dd029ddf4f3bd","",90260,283490613,187],
    ["lamborghini_countach_5000_qv_1985","Lamborghini Countach 5000 QV",1985,9,0,0,1490,449,534,500,7500,4.14,2.45,3,"2f3d0b1bb4d8434483570201d5c67cae","",25538,283489137,152],
    ["lamborghini_huracan_lp_610_4_2015","Lamborghini Huracan LP 610-4",2015,9,1,0,1553,602,677.9,560,8500,4.459,2.62,3,"ec1caf01495346a6abbd7e833696c5c8","",837719,283489645,187],
    ["lamborghini_huracan_performante_2018","Lamborghini Huracan Performante",2018,9,1,0,1550,631,726.3,600,8500,4.506,2.62,3,"cfa91c978d4e4dd7b7b7a4462082a3a7","",107075,283489653,187],
    ["porsche_911_gt3_cup_992_2021","Porsche 911 GT3 Cup (992)",2021,9,0,0,1260,510,585.7,470,8750,4.585,2.459,3,"152f1b77dea048869c126c63f4002f37","",1030866,1357231889,155],
    ["porsche_911_gt3_rs_991_1_2016","Porsche 911 GT3 RS (991.1)",2016,9,0,0,1420,500,576.5,460,8800,4.545,2.456,3,"03a45d6d62a94ed9bfd308e2ac96cca3","",39763,1357231889,155],
    ["toyota_castrol_tom_s_supra_gt500_jgtc_1997","Toyota Castrol TOM'S Supra GT500 (JGTC)",1997,9,0,1,1100,480,683.6,600,8000,4.52,2.55,3,"b32ffedac5e14a2c960e03185f2f89d0","",22896,1357231449,154],
    ["toyota_woodone_tom_s_supra_gt500_jza80_jgtc_2003","Toyota Woodone TOM'S Supra GT500 (JZA80 JGTC)",2003,9,0,0,1100,480,581,510,8000,4.52,2.55,3,"d5e474d0cecf4688b488d84819dc8790","",2633,1357231473,155],
]);

export const R2_STARTER_VAULT_CARS: readonly R2CarEntry[] = hydrate([
    ["kolmogorov_hatchback","Kolmogorov Hatchback",1996,5,2,0,1080,185,230,205,7800,4.18,2.52,0,"kolmogorov_hatchback","",1800,3215250860,20],
    ["crotch_rocket","Crotch Rocket",2001,4,0,1,420,210,280,190,11500,2.45,1.56,3,"crotch_rocket","",2200,2441405202,38],
    ["starfox_rocket","Starfox Rocket",1997,2,1,6,980,760,880,740,9200,4.65,2.74,3,"starfox_rocket","",2600,3569525136,138],
]);
