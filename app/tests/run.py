#!/usr/bin/env python3
"""gasBase test suite: syntax, static regressions, MCP contract."""
import json, os, re, shutil, subprocess, sys, tempfile

D = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
MCP = '/workspace/tools/gasbase-mcp'
results = []


def check(name, fn):
    try:
        detail = fn()
        results.append((name, True, detail or ''))
    except AssertionError as e:
        results.append((name, False, str(e)))
    except Exception as e:
        results.append((name, False, '%s: %s' % (type(e).__name__, e)))


def gs_files():
    return sorted(f for f in os.listdir(D) if f.endswith('.gs'))


def js_syntax(path, src=None):
    tmp = tempfile.NamedTemporaryFile('w', suffix='.js', delete=False)
    tmp.write(src if src is not None else open(path).read())
    tmp.close()
    r = subprocess.run(['node', '--check', tmp.name], capture_output=True, text=True)
    os.unlink(tmp.name)
    assert r.returncode == 0, r.stderr.strip().splitlines()[0] if r.stderr else 'syntax error'
    return 'ok'


def app_js():
    s = open(os.path.join(D, 'App.html')).read()
    m = re.search(r'<script>\n(.*)\n</script>\s*$', s, re.S)
    assert m, 'App.html must end with a single </script>'
    return m.group(1)


def test_gs_syntax():
    for f in gs_files():
        js_syntax(os.path.join(D, f))
    return '%d files' % len(gs_files())


def test_app_syntax():
    return js_syntax(None, app_js())


def test_no_html_shadow():
    js = app_js()
    decls = list(re.finditer(r'(?:const|let|var)\s+(?:\[\s*html\s*[,=]|html\s*=)', js))
    assert len(decls) == 1, '%d declarations of "html" (only the htm binding is allowed)' % len(decls)
    tail = js[decls[0].end():decls[0].end() + 40]
    assert 'htm.bind' in tail, 'the only "html" declaration must be the htm tag binding'
    return 'only the htm binding'


def test_no_raw_script_close():
    js = app_js()
    assert '</script>' not in js, 'raw </script> inside app JS truncates the page (use \\x3C/script>)'
    return 'clean'


def test_no_direct_localstorage():
    js = app_js()
    # the store shim is the one place allowed to touch the Web Storage API
    a = js.index('const store = (function')
    b = js.index('})();', a)
    outside = js[:a] + js[b:]
    hits = re.findall(r'(?<!store\.)localStorage\.(?:get|set|remove)Item', outside)
    assert not hits, '%d direct localStorage calls (must go through store.*)' % len(hits)
    assert 'localStorage' in js[a:b], 'store shim must persist to localStorage'
    return 'store shim only'


def test_no_duplicate_functions():
    # Apps Script loads every file into one scope: a repeated top-level name
    # silently wins, which is how devUsage_ ended up defined twice.
    seen = {}
    for f in gs_files():
        for m in re.finditer(r'^function\s+(\w+)\s*\(', open(os.path.join(D, f)).read(), re.M):
            seen.setdefault(m.group(1), []).append(f)
    dups = {k: v for k, v in seen.items() if len(v) > 1}
    assert not dups, 'duplicate top-level functions: ' + ', '.join('%s (%s)' % (k, '+'.join(v)) for k, v in dups.items())
    return '%d unique' % len(seen)


def test_components_defined():
    # A page rendering <${Page}> with no Page function crashes the whole route.
    js = app_js()
    used = set(re.findall(r'<\$\{(\w+)\s*[\s/>}]', js))
    decl = r'(?:function|class)\s+(\w+)|(?:const|let|var)\s+(\w+)\s*='
    def names(src):
        return set(a or b for a, b in re.findall(decl, src))
    defined = names(js)
    ui = os.path.join(D, 'Ui.html')
    if os.path.exists(ui):
        defined |= names(open(ui).read())
    missing = sorted(n for n in used if n not in defined and n not in ('true', 'false', 'null'))
    assert not missing, 'components used but never defined: ' + ', '.join(missing)
    return '%d components' % len(used)


def test_site_fn_fence():
    s = open(os.path.join(D, 'Hosting.gs')).read()
    assert "'use strict'" in s, 'user function bodies must run in strict mode, otherwise this reaches the global object'
    assert 'FN_DENY' in s, 'the shadowed-name list is missing'
    return 'strict + shadowed'


def test_pages_have_boundary():
    js = app_js()
    assert 'class Boundary' in js, 'ErrorBoundary missing'
    assert 'pageBody' in js and 'Boundary} key=${ctx.view}' in js, 'page switch not wrapped by Boundary'
    return 'wrapped'


def test_mcp_contract():
    if not os.path.isdir(MCP):
        return 'skipped (gasbase-mcp not cloned next to this repo)'
    mock = subprocess.Popen(['node', os.path.join(MCP, 'test', 'mock-server.js')],
                            stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    try:
        import time
        time.sleep(0.8)
        r = subprocess.run(['node', os.path.join(MCP, 'test', 'smoke.js')],
                           capture_output=True, text=True, timeout=90)
        assert r.returncode == 0, (r.stdout + r.stderr)[-300:]
        lines = [l for l in r.stdout.splitlines() if l.strip()]
        tools_line = [l for l in lines if l.startswith('tools: ')]
        assert tools_line, 'no tool count reported: ' + '; '.join(lines)
        count = int(tools_line[0].split(':')[1])
        assert count >= 40, 'expected at least 40 tools, got %d' % count
        for probe in ('sql select:', 'put etag len:', 'watch events:', 'resources:', 'prompt mentions idea:'):
            assert any(l.startswith(probe) for l in lines), 'missing smoke output: ' + probe
        return '%d checks, %d tools' % (len(lines), count)
    finally:
        mock.terminate()


def test_harness_builds():
    r = subprocess.run([sys.executable, os.path.join(D, 'tests', 'build-harness.py')],
                       capture_output=True, text=True)
    assert r.returncode == 0, r.stderr[-300:]
    h = open(os.path.join(D, 'tests', 'harness.html')).read()
    assert 'class Boundary' in h and 'emptyCtx' in h
    return 'built'


check('gs syntax', test_gs_syntax)
check('app js syntax', test_app_syntax)
check('no html shadowing', test_no_html_shadow)
check('no raw </script>', test_no_raw_script_close)
check('localStorage guarded', test_no_direct_localstorage)
check('error boundary', test_pages_have_boundary)
check('no duplicate functions', test_no_duplicate_functions)
check('components defined', test_components_defined)
check('site fn fence', test_site_fn_fence)
check('mcp contract', test_mcp_contract)
check('harness build', test_harness_builds)

ok = sum(1 for _, p, _ in results if p)
for name, passed, detail in results:
    print(('PASS' if passed else 'FAIL') + '  ' + name.ljust(24) + detail)
print('\n%d/%d passed' % (ok, len(results)))
sys.exit(0 if ok == len(results) else 1)
