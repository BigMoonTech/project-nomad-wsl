// Run only in smoke-compose's disposable DB/cache, without a Docker socket.
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { rename, writeFile, readFile, chmod, rm } from 'node:fs/promises'
import 'reflect-metadata'
import { Ignitor } from '@adonisjs/core'

const root = new URL('file:///app/')
const app = new Ignitor(root, { importer: (path) => import(path.startsWith('.') ? new URL(path, root).href : path) })
  .tap((application) => application.booting(() => import('#start/env'))).createApp('console')
await app.init()
await app.boot()
try {
  const { MapService, MapPreflightTimeoutError, MapPreflightAbortedError } = await import('./app/services/map_service.js')
  const { default: MapsController } = await import('./app/controllers/maps_controller.js')
  for (const outcome of ['success', 'timeout', 'disconnect', 'failure']) {
    const rawResponse = new EventEmitter()
    rawResponse.writableFinished = false
    let status, body, signal
    const service = { extractPreflight: async (_payload, abortSignal) => {
      signal = abortSignal
      if (outcome === 'disconnect') {
        rawResponse.emit('close')
        assert.equal(signal.aborted, true)
        throw new MapPreflightAbortedError('cancelled')
      }
      if (outcome === 'timeout') throw new MapPreflightTimeoutError('Try fewer countries')
      if (outcome === 'failure') throw new Error('real failure')
      return { tiles: 12, bytes: 1024 }
    } }
    const controller = new MapsController(service)
    const context = {
      request: { validateUsing: async () => ({ countries: ['CA'] }) },
      response: { response: rawResponse, status: (code) => { status = code; return context.response }, send: (value) => { body = value; return value } },
    }
    if (outcome === 'failure') await assert.rejects(controller.extractPreflight(context), /real failure/)
    else {
      const result = await controller.extractPreflight(context)
      if (outcome === 'success') { assert.deepEqual(result, { tiles: 12, bytes: 1024 }); rawResponse.writableFinished = true; rawResponse.emit('close'); assert.equal(signal.aborted, false) }
      if (outcome === 'timeout') { assert.equal(status, 504); assert.match(body.message, /fewer countries/) }
      if (outcome === 'disconnect') assert.equal(result, undefined)
    }
  }
  const abort = new AbortController()
  abort.abort()
  await assert.rejects(new MapService().runDryRun({url:'http://invalid', date:'test', key:'test'}, '/tmp/unused', 5, abort.signal), MapPreflightAbortedError)
  // Replace the binary only inside this disposable container, then observe a real
  // child receiving SIGTERM. No planet archive or installed map is involved.
  const binary = '/usr/local/bin/pmtiles'
  const marker = '/tmp/nomad-preflight-child'
  await rename(binary, binary + '.smoke-original')
  try {
    await writeFile(binary, `#!/usr/local/bin/node\nconst fs=require('node:fs');\nprocess.on('SIGTERM',()=>{fs.writeFileSync('${marker}.stopped','yes');process.exit(0)});\nfs.writeFileSync('${marker}.started',String(process.pid));\nsetInterval(()=>{},1000);\n`)
    await chmod(binary, 0o755)
    const cancel = new AbortController()
    const estimate = new MapService().runDryRun({url:'http://invalid',date:'test',key:'test'},'/tmp/unused',5,cancel.signal)
    const rejected = assert.rejects(estimate, MapPreflightAbortedError)
    for(let n=0;n<100;n++){if(await readFile(marker+'.started','utf8').catch(()=>''))break;await new Promise(r=>setTimeout(r,20))}
    assert.ok(await readFile(marker+'.started','utf8'))
    cancel.abort()
    await rejected
    for(let n=0;n<100;n++){if(await readFile(marker+'.stopped','utf8').catch(()=>''))break;await new Promise(r=>setTimeout(r,20))}
    assert.equal(await readFile(marker+'.stopped','utf8'),'yes')
  } finally { await rm(binary); await rename(binary+'.smoke-original',binary); await rm(marker+'.started',{force:true}); await rm(marker+'.stopped',{force:true}) }
  console.log('PASS: map success, completed response, 504 timeout, disconnect and genuine failure paths')
  console.log('PASS: abandoning an estimate terminates its real child process')

  const { default: Service } = await import('#models/service')
  const { DockerService } = await import('./app/services/docker_service.js')
  const { ContainerRegistryService } = await import('./app/services/container_registry_service.js')
  const { NOMAD_KOLIBRI_IMAGE, NOMAD_KOLIBRI_SOURCE } = await import('./app/utils/kolibri_runtime.js')
  const name = 'nomad_kolibri_2'
  const official = 'learningequality/kolibri:0.19.4'
  const config = { Env: ['KOLIBRI_ZIP_CONTENT_PORT=8311', 'KEEP=yes'], HostConfig: { Binds: ['/isolated/kolibri-gen2:/kolibri'], PortBindings: {'8080/tcp':[{HostPort:'18310'}], '8311/tcp':[{HostPort:'8311'}]} } }
  const realUpdates = ContainerRegistryService.prototype.getAvailableUpdates
  try {
    let args
    ContainerRegistryService.prototype.getAvailableUpdates = async (...received) => { args=received; return [{tag:'1.35.300'}, {tag:'1.35.106'}] }
    for (const arch of ['amd64', 'arm64']) {
      const updates = await new DockerService().getAvailableServiceUpdates({ service_name:name, container_image:official }, arch)
      assert.equal(args[0], NOMAD_KOLIBRI_IMAGE); assert.equal(args[1], arch)
      assert.deepEqual(updates.map(x=>x.tag), ['1.35.300'])
    }
    await new DockerService().getAvailableServiceUpdates({ service_name:name, container_image:official, is_user_modified:true }, 'arm64')
    assert.equal(args[0], official)
  } finally { ContainerRegistryService.prototype.getAvailableUpdates=realUpdates }
  for (const scenario of ['install', 'update', 'rollback']) {
    const service = await Service.findByOrFail('service_name', name)
    service.merge({ container_image:official, source_repo:'https://github.com/learningequality/kolibri', installed:scenario!=='install', installation_status:'idle', is_custom:false, is_user_modified:false, depends_on:null })
    await service.save()
    let oldName=name, oldRunning=true, oldRemoved=false, replacementRemoved=false, created, pulled
    const old = { inspect:async()=>({Config:{Env:config.Env, Cmd:null}, HostConfig:config.HostConfig, NetworkSettings:{Networks:{isolated:{}}}}), stop:async()=>{oldRunning=false},start:async()=>{oldRunning=true}, rename:async({name:next})=>{oldName=next},remove:async()=>{oldRemoved=true} }
    const replacement = {start:async()=>{if(scenario==='rollback')throw new Error('test start failure')}, remove:async()=>{replacementRemoved=true}, inspect:async()=>({State:{Running:true}})}
    const docker = new DockerService()
    docker.docker = { info:async()=>({LoggingDriver:'json-file'}), listContainers:async()=>oldRemoved?[]:[{Id:'old',Names:[`/${oldName}`],State:oldRunning?'running':'exited'}],getContainer:()=>old,createContainer:async(options)=>{created=options;return replacement} }
    docker._broadcast=()=>{}
    docker._applyHostStorageRoot=async()=>{}
    docker._checkImageExists=async()=>false
    docker.pullImage=async(image)=>{pulled=image}
    if (scenario==='install') await docker._createContainer(service, structuredClone(config))
    else assert.equal((await docker.updateContainer(name,'1.35.300')).success, scenario!=='rollback')
    assert.equal(pulled,NOMAD_KOLIBRI_IMAGE); assert.equal(created.Image,NOMAD_KOLIBRI_IMAGE)
    assert.deepEqual(created.HostConfig.Binds,config.HostConfig.Binds)
    assert.deepEqual(created.HostConfig.PortBindings,config.HostConfig.PortBindings)
    assert.deepEqual(created.Env,config.Env)
    if (scenario==='install') assert.equal(created.HostConfig.LogConfig?.Config?.['max-size'],'10m')
    const saved=await Service.findByOrFail('service_name',name)
    assert.equal(saved.installation_status,'idle')
    assert.equal(saved.container_image, scenario==='rollback'?official:NOMAD_KOLIBRI_IMAGE)
    if(scenario==='rollback'){assert.ok(oldRunning);assert.equal(oldName,name);assert.ok(!oldRemoved);assert.ok(replacementRemoved)}
    else assert.equal(saved.source_repo,NOMAD_KOLIBRI_SOURCE)
    console.log(`PASS: Kolibri ${scenario} preserves data binds, both ports and environment`)
  }
} finally { await app.terminate() }
