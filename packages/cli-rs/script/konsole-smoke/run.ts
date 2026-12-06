// Optional Linux visual smoke test, requiring Konsole, Qt6Widgets headers,
// g++, util-linux script, dbus-run-session, and Python Pillow.
// No live service or user's GUI is used; only the offscreen fixture is captured.
import { cp, mkdir, mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import { startFakeServer } from "../../parity/lib/fake-server"
import { assistant, session, user } from "../../parity/lib/app"

const root = path.resolve(import.meta.dir, "../..")
const binary = path.resolve(process.argv[2] ?? path.join(root, "target/release/opencode-native"))
const stage = await mkdtemp(path.join(tmpdir(), "konsole-ocui-"))
const home = stage + "/home", config = home + "/.config", work = stage + "/work"
const id = "ses_ocui_test"
const run = (args: string[]) => {
  const result = Bun.spawnSync(args, { stdout: "pipe", stderr: "pipe" })
  if (result.exitCode !== 0) throw new Error(args[0] + ": " + result.stderr.toString() + result.stdout.toString())
  return result.stdout.toString().trim()
}
const quote = (s: string) => "'" + s.replaceAll("'", "'\\''") + "'"

const flow = process.argv[3] === "flow"
const gallery = flow ? await Bun.file(root+"/crates/plugin/examples/pipe/rich-ui/gallery.json").json() : []
const charts = flow ? gallery.filter((p: {type: string}) => p.type === "flow") : [
  {type:"dashboard",title:"Radeon 780M Prefill",children:[
    {type:"bar",title:"Prefill speed",unit:"tok/s",highlight:"Wave 11",data:[
      ["Baseline",285.79],["Switches",334.04],["Direct FP16",354.26],
      ["UMA-native",386.80],["HC + QSA",413.34],["Wave 10",459.97],["Wave 11",490.51]
    ]},
    {type:"metric",title:"Throughput gain",unit:"tok/s",data:[["Wave 11",490.51,285.79]],better:"higher"},
    {type:"metric",title:"Processing time",unit:"s",data:[["32K",66.8,114.65]],better:"lower"}]},
  {type:"dashboard",title:"Model behavior",children:[
    {type:"line",title:"GPT-like",domain:[0,100],x:"Turns",series:[
      {label:"Productivity",color:"red",data:[92,90,84,72,48,26,13,8,6]},
      {label:"Rigidity",color:"purple",data:[34,40,48,55,64,74,83,90,96]}]},
    {type:"line",title:"Claude-like",domain:[0,100],x:"Turns",series:[
      {label:"Productivity",color:"green",data:[28,48,65,77,83,83,81,77,73]},
      {label:"Instruction adherence",color:"orange",data:[92,88,81,70,58,46,34,22,10]}]}
  ],note:"Conceptual curves, not measured"}
]

try {
  for (const dir of [config+"/opencode/plugins",home+"/.local/share/konsole",home+"/.local/state",home+"/.cache",work,stage+"/tmp"])
    await mkdir(dir,{recursive:true})
  await cp(root+"/crates/plugin/examples/pipe/rich-ui",config+"/opencode/plugins/rich-ui",{recursive:true})
  await Bun.write(config+"/opencode/cli.json",JSON.stringify({animations:false,theme:{name:"opencode"}}))
  await Bun.write(home+"/.local/share/konsole/Shine.profile",
    "[Appearance]\nColorScheme=Linux\nFont=JetBrains Mono Medium,11,-1,5,500,0,0,0,0,0,0,0,0,0,0,1,Regular\n[General]\nName=Shine\nParent=FALLBACK/\n")
  run(["g++","-shared","-fPIC","-O2",import.meta.dir+"/grab.cpp","-o",stage+"/grab.so",
    ...run(["pkg-config","--cflags","--libs","Qt6Widgets"]).split(/\s+/),"-ldl"])
  const entry = {...session(id,"Rich UI reproduction",{directory:work}),agent:"build",model:{providerID:"provider",id:"model"}}
  const fence = String.fromCharCode(96).repeat(3)
  const reply = charts.map(c=>fence+"ocui\n"+JSON.stringify(c)+"\n"+fence).join("\n\n")
  const server = await startFakeServer({fallback:"tui",routes:[
    {path:"/api/session",json:{data:[entry],cursor:{}}},
    {path:"/api/session/"+id,json:{data:entry}},
    {path:"/api/session/"+id+"/message",json:{data:[assistant("msg_answer",reply,11),user("msg_probe","Show graphics",10)],cursor:{}}},
    ...["inbox","permission","form"].map(t=>({path:"/api/session/"+id+"/"+t,json:{data:[]}})),
    {method:"POST",path:"/api/session/:sessionID/view",json:{}},
  ]})
  try {
    const env = {
      PATH:path.dirname(process.execPath)+":"+(process.env.PATH??"/usr/bin:/bin"),LANG:"C.UTF-8",
      HOME:home,OPENCODE_TEST_HOME:home,XDG_CONFIG_HOME:config,XDG_DATA_HOME:home+"/.local/share",
      XDG_STATE_HOME:home+"/.local/state",XDG_CACHE_HOME:home+"/.cache",TMPDIR:stage+"/tmp",
      OPENCODE_DISABLE_AUTOUPDATE:"1",OPENCODE_PASSWORD:server.password,QT_QPA_PLATFORM:"offscreen",
      OCUI_GRAB:stage+"/grab-",
    }
    const cli=["timeout","-s","INT","9s",binary,"--server",server.url,"-s",id,work].map(quote).join(" ")
    const proc=Bun.spawn(["timeout","16s","dbus-run-session","--","env","LD_PRELOAD="+stage+"/grab.so","konsole",
      "--separate","--profile","Shine","-e","env","-u","LD_PRELOAD","script","-q","-c",cli,stage+"/trace"],
      {cwd:work,env,stdout:Bun.file(stage+"/stdout"),stderr:Bun.file(stage+"/stderr")})
    await proc.exited
    console.log(run(["python3",import.meta.dir+"/verify.py",stage,...(flow?["flow"]:[])]))
  } finally { await server.stop() }
} finally { await rm(stage,{recursive:true,force:true}) }
