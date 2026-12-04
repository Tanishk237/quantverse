// Runs inside the opaque frame's worker. It receives static runtime bytes and the current exercise only.
const bundleOrigin = 'https://quantverse-runtime.invalid/';
const maxOutputCharacters = 16_000;
const maxResultCharacters = 1_050_000;
const decoder = new TextDecoder();

self.addEventListener('message', run, {once:true});

async function run({data:request}) {
  const {assets, packages, code, grading, sample} = request;
  const assetUrl = name => new URL(name, bundleOrigin).href;
  const urls = [];
  let stdout = '';
  let stderr = '';
  let clipped = false;
  const collect = (previous,chunk) => {
    const remaining = maxOutputCharacters-stdout.length-stderr.length;
    if (chunk.length>remaining) clipped = true;
    return previous+chunk.slice(0,Math.max(0,remaining));
  };
  const output = chunk => {stdout=collect(stdout,chunk+'\n');};
  const errorOutput = chunk => {stderr=collect(stderr,chunk+'\n');};
  const byteOutput = write => {
    const streamDecoder = new TextDecoder();
    return buffer => {
      const remaining = Math.max(0,maxOutputCharacters-stdout.length-stderr.length);
      if (buffer.length>remaining) clipped = true;
      if (remaining) write(streamDecoder.decode(buffer.subarray(0,remaining),{stream:true}));
      return buffer.length;
    };
  };
  const asModule = name => {
    const url = URL.createObjectURL(new Blob([assets[name]],{type:'text/javascript'}));
    urls.push(url);
    return import(url);
  };

  // The loader sees only the assets supplied by the workspace. CSP separately denies network access.
  globalThis.fetch = async resource => {
    const requested = new URL(typeof resource==='string'||resource instanceof URL ? resource : resource.url);
    const name = requested.pathname.slice(1);
    if (requested.origin!==new URL(bundleOrigin).origin || requested.search || !Object.hasOwn(assets,name)) {
      throw new TypeError('The Python worker cannot fetch this resource.');
    }
    const type = name.endsWith('.wasm')?'application/wasm':'application/octet-stream';
    return new Response(assets[name],{headers:{'Content-Type':type}});
  };

  // The blob bootstrap uses dynamic imports exclusively. Block importScripts before Pyodide probes it.
  self.importScripts = () => {throw new TypeError('External scripts are unavailable in the Python worker.');};

  try {
    const [{loadPyodide},{default:createPyodideModule}] = await Promise.all([asModule('pyodide.mjs'),asModule('pyodide.asm.mjs')]);
    const pyodide = await loadPyodide({
      indexURL:bundleOrigin,
      packageBaseUrl:bundleOrigin,
      cdnUrl:bundleOrigin,
      stdLibURL:assetUrl('python_stdlib.zip'),
      lockFileContents:decoder.decode(assets['pyodide-lock.json']),
      jsglobals:Object.freeze(Object.create(null)),
      createPyodideModule,
      args:[],
      stdin:()=>null,
      stdout:output,
      stderr:errorOutput,
      env:{MPLBACKEND:'Agg',MPLCONFIGDIR:'/tmp/quantverse-mpl'},
      enableRunUntilComplete:false,
      packages,
    });
    globalThis.fetch = () => Promise.reject(new TypeError('Network access is disabled in Python runs.'));
    // User code has no JS global proxy. These worker APIs are unnecessary after bootstrap.
    self.Worker = undefined;
    self.XMLHttpRequest = undefined;
    self.WebSocket = undefined;
    self.EventSource = undefined;
    pyodide.setStdout({write:byteOutput(chunk=>{stdout=collect(stdout,chunk);})});
    pyodide.setStderr({write:byteOutput(chunk=>{stderr=collect(stderr,chunk);})});
    const namespace = pyodide.toPy({});
    try {
      namespace.set('learner_code',code);
      namespace.set('grading_code',grading);
      namespace.set('sample_csv',sample);
      namespace.set('enabled_packages',packages.join(','));
      self.postMessage({type:'running'});
      const serialized=pyodide.runPython(decoder.decode(assets['education.py']),{globals:namespace});
      if(typeof serialized!=='string'||serialized.length>maxResultCharacters)throw new Error('Python plot output exceeded the limit.');
      const {error,check,series,figures}=JSON.parse(serialized);
      if (!Array.isArray(series)||series.length>4||!series.every(item=>
        typeof item?.label==='string'&&item.label.length<=64 && Array.isArray(item.values)&&item.values.length<=1000&&
        item.values.every(value=>value===null||Number.isFinite(value))
      )||!Array.isArray(figures)||figures.length>2||!figures.every(value=>typeof value==='string'&&value.length<=430_000)) {
        throw new Error('Python returned invalid plot output.');
      }
      self.postMessage({type:'result',error:String(error).slice(-3500),check:['passed','review'].includes(check)?check:null,series,figures,stdout,stderr,clipped});
    } finally {
      namespace.destroy();
    }
  } catch (error) {
    self.postMessage({type:'error',message:String(error?.message || error).slice(-3500)});
  } finally {
    for (const url of urls) URL.revokeObjectURL(url);
  }
}
