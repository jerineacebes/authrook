// Compose and the CLI still use the historical spelling internally. Normalize
// per field, never by precedence. Empty assignments also count as present.
const secrets=['KEY','MAIL_KEY','ADMIN_KEY'];
const suffixes=new Set(['ENV','IMAGE','APP_DIR','SECRET_DIR','COOKIE_PROFILE',
  'VERIFY_PATH','RESET_PATH','VERIFY_ALTERNATES','RESET_ALTERNATES',
  ...secrets,...secrets.map(s=>s+'_FILE')]);

export function canonical(key) {
  const suffix=key.replace(/^(AUTHROOK|FERRULATCH)_/,'');
  return suffix!==key && suffixes.has(suffix)?'FERRULATCH_'+suffix:key;
}

export function normalize(entries) {
  const values=Object.create(null);
  for(const [key,value] of entries) {
    const name=canonical(key);
    if(Object.hasOwn(values,name)) throw Error('Expected unique settings. Use one spelling per option.');
    values[name]=value;
  }
  for(const name of secrets.map(s=>'FERRULATCH_'+s))
    if(name in values && name+'_FILE' in values) throw Error('Set exactly one key or key file.');
  if(!['development','production'].includes(values.FERRULATCH_ENV??'development'))
    throw Error('Invalid environment setting.');
  if(!['ferrulatch','authrook'].includes(values.FERRULATCH_COOKIE_PROFILE??'ferrulatch'))
    throw Error('Invalid cookie profile.');
  return values;
}

export function environment(input) {
  return normalize(Object.entries(input));
}
