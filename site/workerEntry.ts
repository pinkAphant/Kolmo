import { KolmoRoom, routeKolmoPartyRequest } from "../src/net/roomServer.ts";
import { handleKolmoSiteRequest, type KolmoSiteEnv } from "./worker.ts";

export { KolmoRoom };

export default {
    async fetch(request: Request, env: KolmoSiteEnv): Promise<Response> {
        return handleKolmoSiteRequest(request, env, routeKolmoPartyRequest);
    },
};
