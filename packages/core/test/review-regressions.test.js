import {test} from 'node:test';
import assert from 'node:assert/strict';
import {fuse,find,syncCorpusCache} from '../retrieval.js';
import * as cache from '../corpus-cache.js';
import {newAiMemoryEntries,entriesToNote} from '../ai-memory.js';
const page={path:'p.md',type:'Decision',title:'Page',body:'text',tags:[]};
for(const prefix of ['', 'tt:']) for(const pair of [['owner/Repo','owner/Repo-docs'],['abcdefgh-one','abcdefgh-two'],['owner/Repo.dot','owner/Repo.dot-more']]){
 test(`project identity preserves ${prefix}${pair.join(' and ')}`,async()=>{
  const docs=pair.map((p,i)=>({id:prefix+'7',projectId:prefix+p,title:'deploy '+i}));
  const fused=fuse([{name:'keyword',docs},{name:'native',docs:[docs[1]]}]);
  assert.equal(fused.length,2);assert.equal(fused[0].projectId,docs[1].projectId);assert.equal(fused[0].title,docs[1].title);
  const result=await find('deploy',{adapter:{bulkFetch:async()=>docs,searchByQuery:async()=>docs},cache:false,minSources:2});assert.equal(result.count,2);
 });
}
test('short project names remain independent unless the adapter supplies fullProjectId',()=>{
 const doc={id:'7',projectId:'abcdefgh-one'};
 assert.equal(fuse([{name:'a',docs:[doc]},{name:'b',docs:[{id:'7',projectId:'abcdefgh'}]}]).length,2);
 assert.equal(fuse([{name:'a',docs:[doc]},{name:'b',docs:[{id:'7',projectId:'abcdefgh',fullProjectId:doc.projectId}]}]).length,1);
});
test('a move between prefix-named projects preserves the destination',async()=>{
 cache.write([{id:'7',projectId:'owner/Repo',title:'old'}]);
 await syncCorpusCache({bulkFetchDelta:async()=>({tasks:[{id:'7',projectId:'owner/Repo-docs',title:'new'}]})});
 assert.equal(cache.read()[0].projectId,'owner/Repo-docs');
});
for(const fence of ['```sh\nls','```npm ci```','~~~sh\nx','````md\n```sh\nx\n```\n````'])for(const where of ['page','personal']){
 test(`${where} ${JSON.stringify(fence)} keeps later structural markers visible`,()=>{
  const entries=[{...page,body:where==='page'?fence:page.body},{...page,path:'tail.md'}];
  const notes=(where==='personal'?fence+'\n\n':'')+entriesToNote(entries,{source:'one'});
  assert.equal(newAiMemoryEntries(entries,notes,{source:'one'}).length,0);
 });
}
test('renamed and moved bundles reuse the same content without losing source-specific reversion',()=>{
 let notes='';const counts=[];const changed={...page,body:'different'};
 for(const [entry,source]of [[page,'one'],[changed,'two'],[page,'one'],[changed,'two'],[page,'one'],[changed,'two'],[page,'renamed'],[changed,'moved']]){
  const fresh=newAiMemoryEntries([entry],notes,{source});counts.push(fresh.length);notes+='\n\n'+entriesToNote(fresh,{source});
 }
 assert.deepEqual(counts,[1,1,0,0,0,0,0,0]);
});
