import { received } from "../role-receiver";
import assert from "node:assert/strict";
import { user, type Scenario } from "../review-fixture";

let endpoint:string,reviewer:string,admin:string;
const gold = [1,2,3,4];
const create = { track: "engineering", trainee: user(204),
  mocks: ["a","b","c","d"].map(id => ({ id, recording: "mock-" + id, gold })) };
export const scenario: Scenario = {
  feature: 65, page: "enablement", endpoint: "interviewer-training-shadow-calibration-mode",
  create, different: { ...create, track: "design" },
  async prepare(origin,auth){
    endpoint=origin+"/api/v2/rj_interview/interviewer-training-shadow-calibration-mode";
    reviewer=auth(204);admin=auth(201);
  },
  async exercise(call,id,page) {
    const panel=async(expected:boolean)=>{
      const headers={authorization:admin};
      const delivered=await fetch(endpoint+"/panel",{method:"POST",headers});
      assert.equal(delivered.status,200);
      assert.equal(received.get(user(101)+":"+user(204)+":engineering")?.active,expected);
      const result=await fetch(endpoint+"/panel?track=engineering&trainee="+user(204),{headers});
      assert.equal((await result.json()).eligible,expected);
    };
    const playback=(mock:string,authorization=reviewer)=>fetch(endpoint+"/playback?id="+id+"&mock="+mock,
      {redirect:"manual",headers:{authorization}});
    assert.equal((await playback("a",admin)).status,403);
    assert.equal((await playback("b")).status,409);
    const video=await playback("a");
    assert.equal(video.status,307);
    assert.equal(video.headers.get("cache-control"),"no-store");
    const location=new URL(video.headers.get("location")!);
    assert.ok(location.pathname.endsWith("/calibration-vault/"+user(101)+"/mock-a.mp4"));
    assert.equal(location.hostname,"127.0.0.1");
    const media=await fetch(location,{redirect:"error"});
    assert.equal(media.status,200);
    assert.equal(media.headers.get("content-type"),"video/mp4");
    await media.body?.cancel();
    // Exercise the redirect target in Chromium, including codec and range handling.
    const dimensions=await page.evaluate(async src=>{
      const video=document.createElement("video");
      video.muted=true;
      video.src=src;
      document.body.append(video);
      try{
        await video.play();
        return [video.videoWidth,video.videoHeight];
      }finally{video.pause();video.remove();}
    },location.href);
    assert.deepEqual(dimensions,[96,54]);
    const { supabaseAdmin } = await import("@/lib/supabase/admin");
    const grant = async () => (await supabaseAdmin.rpc("rj_panel_eligible",
      { p_tenant: user(101), p_user: user(204), p_track: "engineering" })).data;
    const changes = async () => {
      const {data,error} = await supabaseAdmin.from("rj_panel_changes").select("trainee,track,valid_until")
        .eq("workspace",user(101)).eq("trainee",user(204)).order("sequence");
      assert.ifError(error);
      return data ?? [];
    };
    assert.equal((await changes()).length,0);
    const submit = (i: number, status: number, ratings = gold) => call(204,"PATCH",status,
      { id, expectedVersion: i+1, action: "score", mockId: create.mocks[i].id, ratings });
    for (const i of [0,1]) await submit(i,200);
    assert.equal(await grant(),false);
    assert.equal((await changes()).length,0);
    assert.equal((await playback("a")).status,409);
    await submit(2,200);
    await panel(true);
    assert.equal(await grant(),true);
    const granted = await changes();
    assert.equal(granted.length,1);
    assert.ok(Date.parse(granted[0].valid_until)>Date.now());
    await submit(2,409);
    await submit(3,200,[4,3,2,1]);
    assert.equal(await grant(),false);
    await panel(false);
    const history = await changes();
    assert.equal(history.length,2);
    assert.equal(history[1].valid_until,null);
  },
};
