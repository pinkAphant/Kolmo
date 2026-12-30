import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { toolList, workshopCommand } from "../src/mcp.ts";

export async function workshopRoute(request:Request, projects:DurableObjectNamespace) {
    const url=new URL(request.url);
    const origin=request.headers.get("origin");
    if(origin && origin!==url.origin) return new Response(null,{status:403});
    const create=url.pathname==="/api/workshop/new" && request.method==="POST";
    const token=create ? crypto.randomUUID()+crypto.randomUUID() :
        request.headers.get("authorization")?.match(/^Bearer ([a-f0-9-]{72})$/)?.[1];
    if (!token) return Response.json({error:"Project bearer token required"},{status:401});
    const stub=projects.get(projects.idFromName(token));
    if (url.pathname==="/api/workshop/assets" && request.method==="PUT") {
        // Forward the file stream separately from JSON commands. The project owns its private prefix.
        return stub.fetch(request);
    }
    if (request.method==="POST" || request.method==="PUT") {
        if(!request.headers.get("content-type")?.startsWith("application/json"))
            return new Response(null,{status:415});
        if (Number(request.headers.get("content-length"))>65536) return new Response(null,{status:413});
    }
    if (create) {
        const response=await stub.fetch(request);
        if(!response.ok) return response;
        return Response.json({...await response.json() as object,token},{status:201,headers:{"cache-control":"no-store"}});
    }
    if (url.pathname!=="/api/mcp") {
        if(url.pathname!=="/api/workshop" && request.method!=="GET") return new Response(null,{status:405});
        return stub.fetch(request);
    }
    if(request.method!=="POST") return new Response(null,{status:405,headers:{allow:"POST"}});
    const server=new Server({name:"kolmo-workshop",version:"1.0.0"},{capabilities:{tools:{}}});
    server.setRequestHandler(ListToolsRequestSchema,async()=>({tools:toolList}));
    server.setRequestHandler(CallToolRequestSchema,async({params})=>{
        try {
            const command=workshopCommand(params.name,params.arguments??{});
            const result=await stub.fetch(new Request(url.origin+"/api/workshop",{
                method:"POST",body:JSON.stringify(command),headers:{"content-type":"application/json"},
            }));
            const data=await result.json() as Record<string,unknown>;
            return {isError:!result.ok,content:[{type:"text",text:JSON.stringify(data)}],structuredContent:data};
        } catch(e) {
            return {isError:true,content:[{type:"text",text:String(e)}]};
        }
    });
    const transport=new WebStandardStreamableHTTPServerTransport({sessionIdGenerator:undefined,enableJsonResponse:true});
    await server.connect(transport);
    try{return await transport.handleRequest(request);}
    finally{await server.close();}
}
