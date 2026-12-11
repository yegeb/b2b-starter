import subprocess,json,urllib.parse
T=subprocess.check_output(['gcloud','auth','print-access-token'],text=True).strip(); p={'pageSize':5000,'currencyCode':'USD'}; found=[]; pages=0
while True:
 u='https://cloudbilling.googleapis.com/v1/services/6F81-5844-456A/skus?'+urllib.parse.urlencode(p)
 r=subprocess.run(['curl','-fsS','-K','-'],input='header = "Authorization: Bearer '+T+'"\nurl = "'+u+'"\n',text=True,capture_output=True)
 if r.returncode: raise RuntimeError('Catalog request failed')
 a=json.loads(r.stdout); pages+=1
 for x in a.get('skus',[]):
  d=x['description'].lower()
  if 'us-central1' in x.get('serviceRegions',[]) and any(t in d for t in ['t2d','c2d','e2 instance','e2 core','e2 ram','balanced pd capacity','standard pd capacity']):
   found.append({'description':x['description'],'skuId':x['skuId'],'pricingInfo':x['pricingInfo']})
 if not a.get('nextPageToken'): break
 p['pageToken']=a['nextPageToken']
print(json.dumps({'pages':pages,'skus':found},indent=2))
