const test = require('node:test');
const assert = require('node:assert/strict');
const { Orchestrator, PLAN_SCHEMA, coordinatorClientOptions, requestCoordinator } = require('../src/orchestrator');
test('coordinator client uses OpenRouter only when selected',()=>{
  assert.deepEqual(coordinatorClientOptions({openaiKey:'test-key'}),{apiKey:'test-key'});
  assert.deepEqual(coordinatorClientOptions({openaiKey:'test-key',coordinatorProvider:'openrouter'}),{
    apiKey:'test-key',
    baseURL:'https://openrouter.ai/api/v1'
  });
  assert.deepEqual(coordinatorClientOptions({openaiKey:'test-key',coordinatorProvider:'gemini'}),{
    apiKey:'test-key',
    baseURL:'https://generativelanguage.googleapis.com/v1beta/openai/'
  });
});
test('Gemini coordinator uses chat completions and structured JSON output',async()=>{
  let request;
  const client={chat:{completions:{create:async (body)=>{request=body;return {choices:[{message:{content:'{"ok":true}'}}]};}}}};
  const response=await requestCoordinator(client,{coordinatorProvider:'gemini'},{model:'gemini-4-hydrogen',instructions:'System instructions',input:'User prompt',schema:{name:'result',schema:{type:'object'}}});
  assert.equal(response.output_text,'{"ok":true}');
  assert.deepEqual(request.messages,[
    {role:'system',content:'System instructions'},
    {role:'user',content:'User prompt'}
  ]);
  assert.deepEqual(request.response_format,{type:'json_schema',json_schema:{name:'result',schema:{type:'object'},strict:true}});
});
test('plan schema is strict and requires dependency information',()=>{
  assert.equal(PLAN_SCHEMA.additionalProperties,false);
  assert.ok(PLAN_SCHEMA.properties.tasks.items.required.includes('dependsOn'));
  assert.equal(PLAN_SCHEMA.properties.tasks.items.additionalProperties,false);
});
test('desktop plan tool is bounded and does not execute actions',async()=>{
  const orchestrator=new Orchestrator(()=>{});
  const result=await orchestrator.runTool('desktop_plan','organize open windows',[]);
  assert.match(result,/no actions executed/i);
  assert.match(result,/approval/i);
  assert.ok(PLAN_SCHEMA.properties.tasks.items.properties.tool.enum.includes('desktop_plan'));
  assert.ok(PLAN_SCHEMA.properties.tasks.items.properties.tool.enum.includes('desktop_vlm_ocr'));
  assert.ok(PLAN_SCHEMA.properties.tasks.items.properties.tool.enum.includes('official_download'));
  assert.ok(PLAN_SCHEMA.properties.tasks.items.properties.tool.enum.includes('directory_list'));
  assert.ok(PLAN_SCHEMA.properties.tasks.items.properties.tool.enum.includes('directory_search'));
  assert.ok(PLAN_SCHEMA.properties.tasks.items.properties.tool.enum.includes('directory_open'));
  assert.ok(PLAN_SCHEMA.properties.tasks.items.properties.tool.enum.includes('file_read'));
  assert.ok(PLAN_SCHEMA.properties.tasks.items.properties.tool.enum.includes('open_pdf'));
  assert.ok(PLAN_SCHEMA.properties.tasks.items.properties.tool.enum.includes('create_cv_pdf'));
  assert.ok(PLAN_SCHEMA.properties.tasks.items.properties.tool.enum.includes('generate_email_draft'));
  assert.ok(PLAN_SCHEMA.properties.tasks.items.properties.tool.enum.includes('open_system_settings'));
  assert.ok(PLAN_SCHEMA.properties.tasks.items.properties.tool.enum.includes('wifi_off'));
  assert.ok(PLAN_SCHEMA.properties.tasks.items.properties.tool.enum.includes('hotspot_on'));
});
