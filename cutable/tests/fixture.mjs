import fs from 'node:fs'
import path from 'node:path'
import {execFileSync as run} from 'node:child_process'
import {createHash} from 'node:crypto'
const temp = fs.mkdtempSync('/private/tmp/desk-demo-'), root = temp+'/root', data = temp+'/videos.json'
const mkdir = p => fs.mkdirSync(p,{recursive:true})
const write = (p,obj) => {mkdir(path.dirname(p));fs.writeFileSync(p,typeof obj==='object'&&!Buffer.isBuffer(obj)?JSON.stringify(obj):obj)}
const names = ['单支原片','单支有版本','分章','混合','空视频']
write(data,names.map((name,i)=>({id:['raw','cut','chapters','mixed','empty'][i],title:name,folder:name})))
write(temp+'/v2','#!/bin/sh\nif [ "$1" = --version ]; then echo "v2 version v0.12.6"; else exit 1; fi\n')
fs.chmodSync(temp+'/v2',0o755)
const makeClip = (file,secs,color) => run('ffmpeg',['-loglevel','error','-f','lavfi','-i',color+':s=640x360:r=30:d='+secs,'-g','30','-c:v','libx264','-preset','ultrafast','-crf','34','-pix_fmt','yuv420p','-movflags','+faststart',file])
makeClip(temp+'/original.mp4',75,'testsrc2=duration=75')
makeClip(temp+'/second.mp4',20,'color=c=0x384574')
run('ffmpeg',['-loglevel','error','-f','lavfi','-i','sine=d=12',temp+'/sample.wav'])
function raws(unit){
  const target=root+'/'+unit
  mkdir(target+'/原片')
  for(const [src,file] of [['original.mp4','A001_开箱口播.mp4'],['second.mp4','A002_桌面特写.mp4'],['sample.wav','B001_补录.wav']]) fs.copyFileSync(temp+'/'+src,target+'/原片/'+file)
  if (process.argv.includes('--large') && unit==='单支原片') run('ffmpeg',['-loglevel','error','-y','-f','lavfi','-i','testsrc2=s=1280x720:r=30:d=120','-g','30','-c:v','libx264','-preset','ultrafast','-crf','16','-pix_fmt','yuv420p','-movflags','+faststart',target+'/原片/A001_开箱口播.mp4'])
  const file='A001_开箱口播.mp4', s=fs.statSync(target+'/原片/'+file)
  write(target+'/.raw-comments.json',{schema:1,brief:'',notes:[14,36].map((at,i)=>({id:'r-'+i,at,text:['开头调整麦克风这段直接剪掉','这里说顺了，从这句接进去，保留自然停顿。'][i],file,fileId:s.dev+':'+s.ino,size:s.size,mtimeMs:Math.floor(s.mtimeMs)}))})
}
function versions(unit){
  const cwd=root+'/'+unit+'/剪辑工程'
  mkdir(cwd+'/out')
  const git=(args,input)=>run('git',args,{cwd,input}).toString().trim()
  git(['init','-q','-b','main'])
  const render='out/final.mp4'
  for(const [i,title] of ['第一版粗剪','压缩停顿','调整开头'].entries()){
    const version='v'+(i+1), raw=fs.readFileSync(temp+(i===1?'/second.mp4':'/original.mp4'))
    const sha=createHash('sha256').update(raw).digest('hex')
    write(cwd+'/'+render,raw)
    write(cwd+'/.v2/objects/'+sha.slice(0,2)+'/'+sha.slice(2),raw)
    const files={'commit.json':{version,render,message:title,model:['gpt-6.3-astra','claude-opus-5','gemini-4-neon'][i],prompts:['按要求调整开头'],saved_at:new Date().toISOString(),changes:[{from:0,to:4,text:'调整开头'},{from:9,to:12,text:'切掉停顿'}]},'assets.json':{[render]:{sha256:sha,size:raw.length,source:'derived'}}}
    const lines=Object.entries(files).map(([name,value])=>{
      write(cwd+'/.v2/'+name,value)
      return '100644 blob '+git(['hash-object','-w','--stdin'],JSON.stringify(value))+'\t'+name+'\n'
    })
    const tree=git(['mktree'],lines.join(''))
    git(['update-ref','refs/tags/'+version,git(['mktree'],'040000 tree '+tree+'\t.v2\n')])
  }
  write(cwd+'/.v2/comments/comments.json',[{id:'c1',version:'v3',at:2,text:'成片调整标题',created_at:new Date().toISOString()}])
}
for(const unit of ['单支原片','单支有版本','分章/1-开场','分章/2-展示','混合','混合/1-补录']) raws(unit)
for(const unit of ['单支有版本','分章/1-开场']) versions(unit)
for(const unit of ['空视频','分章/3-结尾','分章/4-完整版']) mkdir(root+'/'+unit+'/原片')
for(const md of ['单支原片/参考.md','分章/讲稿.md','分章/1-开场/开场.md','分章/1-开场/剪辑回报.md'])write(root+'/'+md,'# 参考稿')
for(const rel of ['分章/1-开场/素材/片段.mp4','分章/1-开场/备用.mp4'])write(root+'/'+rel,fs.readFileSync(temp+'/second.mp4'))
mkdir(root+'/访达已有')
console.log(temp)
