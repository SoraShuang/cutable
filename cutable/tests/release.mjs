// 发布清单更新时，检查 v2 上游签过的 checksums.txt。运行时只取固定版本的 ZIP。
// https://github.com/agentnativeinc/v2/blob/fb0580bb/cmd/v2/update.go#L27-L30
import {createPublicKey, verify} from 'node:crypto'
import fs from 'node:fs'
import assert from 'node:assert/strict'
const release=JSON.parse(fs.readFileSync(new URL('../tools.json',import.meta.url)))
const signingKey=createPublicKey({key:{kty:'OKP',crv:'Ed25519',x:'Yjs9xfruprB6_6SVFzclHFvS5zpMRbG59AXEZ1abYTQ'},format:'jwk'})
const sums=Buffer.from('YWQxMzg3NWMwOGFmNWM4Mjg1NjY5YWE5OTEyNzc5Nzc3N2I2OTU5MGZjMmNkOWZkYzkwOTkwZDNkNmJkMWU5YyAgdjItbWFjb3MuemlwCjYyY2RkOGY3Mzc3ODI5YjgzNWJhYzQ4NjE5ODg5YmI0OTUxZjg5ZDNkYTlhNDJhMjQ5YzlhOTMyYjk4NjlmMjggIHYyLWxpbnV4LWFtZDY0CmM3YzNiNjE3NTg0MjNmYThhZjQ4MzkyYjM5YzVlNWU2YmM3ZGJmZGVjMDk1YjVlZjliOWZkMzAzYzdjMTZmY2EgIHYyLWxpbnV4LWFybTY0Cg==','base64')
const signature=Buffer.from('OUAMoeV68zOiScsWleemYmYHaLo5ku74Et5YDf7h6MW2GWXqY7CDh/QhTuGj2W/ZVy046IfNBaWoPfGPf0CuDg==','base64')
assert.equal(verify(null,sums,signingKey,signature),true)
assert.ok(sums.toString().split('\n').includes(release.v2.sha256+'  v2-macos.zip'))
assert.equal(release.v2.url,'https://v2.video/releases/'+release.v2.version+'/v2-macos.zip')
signature[0]^=1
assert.equal(verify(null,sums,signingKey,signature),false)
for(const r of Object.values(release)) {
  assert.match(r.url,/^https:\/\/(v2\.video|ffmpeg\.martin-riedl\.de)\//)
  for(const key of ['sha256','memberSHA256']) assert.match(r[key],/^[a-f0-9]{64}$/)
  assert.ok(r.archiveBytes>0 && r.archiveBytes<r.memberBytes && r.memberBytes<80_000_000)
}
console.log('PASS 固定清单与 v2 发布签名、错签拒绝')
