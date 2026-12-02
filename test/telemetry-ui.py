import functools
import http.server
import json
import pathlib
import subprocess
import threading

from playwright.sync_api import expect, sync_playwright


root = pathlib.Path(__file__).resolve().parents[1]
work = root / "work"
work.mkdir(exist_ok=True)
fixture = json.loads(subprocess.check_output([
    "node", "-e",
    "const {normalizeConfig}=require('./src/core/config.cjs');"
    "const {BUILTINS}=require('./src/core/presets.cjs');"
    "console.log(JSON.stringify({config:normalizeConfig({}),builtins:BUILTINS,security:{configured:true},nativeStatus:{}}))"
], cwd=root, encoding="utf-8"))
fixture["hostMode"] = "tauri-native"
fixture["config"]["integration"] = {"enabled": False}
class QuietHandler(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *args):
        pass


handler = functools.partial(QuietHandler, directory=root)
server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), handler)
threading.Thread(target=server.serve_forever, daemon=True).start()
base = f"http://127.0.0.1:{server.server_port}"
conversation = "abcdef12-abcd-abcd-abcd-abcdef123456"
errors = []

try:
    with sync_playwright() as p:
        browser = p.chromium.launch(channel="msedge")
        page = browser.new_page(viewport={"width": 1100, "height": 740}, reduced_motion="reduce")
        page.on("pageerror", lambda error: errors.append(str(error)))
        page.add_init_script(
            "window.fixture=" + json.dumps(fixture, ensure_ascii=False) + r""";
            window.calls=[];
            window.__TAURI__={core:{invoke:async(name,args)=>{
              window.calls.push(name);
              switch(name){
                case 'bootstrap':return window.fixture;
                case 'unlock':case 'lock':return {};
                case 'save':window.fixture.config=args.config;return window.fixture;
                case 'get_quota':return {sources:[{source:'antigravity', observedAt:Date.now(), groups:[{name:'Gemini',buckets:[{window:'5h',remainingPercent:0,stale:true}]}]}]};
                case 'usage':return {state:'ready',models:[
                  {name:'Gemini',requests:2,inputTokens:100,outputTokens:100,cacheReadTokens:25,errors:0},
                  {name:'Claude',requests:1,inputTokens:100,outputTokens:1,cacheReadTokens:75,errors:1}
                ]};
                case 'import_preset':{
                  const preset=window.fixture.config.presets.find(item=>item.id===window.fixture.config.selectedPreset);
                  preset.name='<span class="markup-probe">Tên riêng</span>';
                  return window.fixture;
                }
                case 'export_preset':return true;
                case 'import_media':return window.fixture;
                case 'import_cues':return window.fixture;
                default:throw new Error('Unrecognized fixture call: '+name);
              }
            }}};
            """
        )
        page.goto(base + "/src/renderer/index.html")
        page.locator("#password").fill("fixture-password")
        page.locator("#auth-submit").click()
        page.locator('[data-panel="usage"]').click()
        expect(page.locator("#usage-data")).to_be_hidden()
        assert page.evaluate("!window.calls.includes('usage')")
        page.locator("#telemetry-enabled").check()
        expect(page.locator("#usage-requests")).to_have_text("3")
        expect(page.locator("#usage-cache")).to_have_text("50%")
        expect(page.locator("#usage-quota")).to_contain_text("0% · cũ")
        page.locator("#usage-model").select_option("Claude")
        expect(page.locator("#usage-errors")).to_have_text("1")
        expect(page.locator("#usage-cache")).to_have_text("75%")
        page.screenshot(path=str(work / "usage-desktop.png"))

        page.locator('[data-panel="themes"]').click()
        page.locator("#import-preset").click()
        expect(page.locator("#selected-name")).to_contain_text('<span class="markup-probe">')
        expect(page.locator(".markup-probe")).to_have_count(0)
        page.locator("#export-preset").click()
        expect(page.locator("#toast")).to_contain_text("Đã xuất preset")
        page.locator('[data-panel="splash"]').click()
        page.locator('[data-import="audio"]').click()
        page.locator("#import-cues").click()
        assert page.evaluate("['import_media','export_preset','import_preset','import_cues'].every(command=>window.calls.includes(command))")
        page.locator('[data-panel="usage"]').click()
        page.locator("#lock-button").click()
        expect(page.locator("#gate")).to_be_visible()
        expect(page.locator("#usage-results").locator("tr")).to_have_count(0)

        embedded = browser.new_page(viewport={"width": 580, "height": 720})
        embedded.on("pageerror", lambda error: errors.append(str(error)))
        native_state = {**fixture, "hostMode": "native-settings-tab", "security": {"configured": True, "unlocked": True},
                        "settingsAppearance": {"mode": "light", "background": "#f9fafb", "foreground": "#18181b",
                                               "muted": "#52525b", "border": "#d4d4d8", "accent": "#2f71e3"}}
        native_state["config"]["integration"]["telemetryEnabled"] = True
        embedded.add_init_script("window.fixture=" + json.dumps(native_state, ensure_ascii=False) + r""";
          window.custom={bootstrap:async()=>window.fixture,onState:callback=>window.customState=callback,onIntegrationStatus:()=>{},
            save:async config=>{window.fixture.config=config;return window.fixture;},
            getQuota:async()=>({sources:[]}),usage:async()=>({state:'ready',models:[
              {name:'Gemini',requests:1,inputTokens:100,outputTokens:50,cacheReadTokens:25,errors:0}
            ]})};
        """)
        embedded.goto(base + "/src/renderer/index.html")
        embedded.evaluate("""()=>document.documentElement.style.background='#f9fafb'""")
        expect(embedded.locator("#native-preset-picker")).to_be_visible()
        expect(embedded.locator("#theme-grid")).to_be_hidden()
        expect(embedded.locator(".workspace")).to_have_css("background-color", "rgba(0, 0, 0, 0)")
        assert embedded.locator("body").evaluate("node=>getComputedStyle(node).getPropertyValue('--host-background').trim()") == "#f9fafb"
        expect(embedded.locator("#native-preset-picker")).to_have_css("appearance", "base-select")
        embedded.locator("#native-preset-picker").focus()
        embedded.keyboard.press("Space")
        assert embedded.locator("#native-preset-picker").evaluate("node=>node.matches(':open')")
        embedded.screenshot(path=str(work / "native-custom-picker-light.png"))
        embedded.keyboard.press("Escape")
        expect(embedded.locator("#preset-name")).to_have_css("color", "rgb(24, 24, 27)")
        assert embedded.locator("#preset-name").evaluate("""node=>{
          const comparable = document.createElement('div');
          comparable.style.background = 'var(--raised)';
          node.after(comparable);
          const matches = getComputedStyle(node).backgroundColor === getComputedStyle(comparable).backgroundColor;
          comparable.remove();
          return matches;
        }""")
        embedded.screenshot(path=str(work / "native-custom-light.png"))
        alternate = next(item for item in native_state["config"]["presets"] if item["id"] != native_state["config"]["selectedPreset"])
        embedded.locator("#native-preset-picker").select_option(alternate["id"])
        expect(embedded.locator("#preset-name")).to_have_value(alternate["name"])
        embedded.wait_for_function("id=>window.fixture.config.selectedPreset===id", arg=alternate["id"])
        embedded.evaluate("window.customState({settingsAppearance:{mode:'dark',background:'#101114',foreground:'#f4f4f5'}})")
        assert embedded.locator("body").evaluate("node=>getComputedStyle(node).getPropertyValue('--host-background').trim()") == "#101114"
        assert embedded.locator(".preview-panel").evaluate("""node=>{
          const comparable = document.createElement('div');
          comparable.style.background = 'var(--surface)';
          node.after(comparable);
          const matches = getComputedStyle(node).backgroundColor === getComputedStyle(comparable).backgroundColor;
          comparable.remove();
          return matches;
        }""")
        embedded.evaluate("""()=>document.documentElement.style.background=
          "linear-gradient(#101114db,#101114eb),url('/src/renderer/white-gundam.png') center/cover" """)
        embedded.screenshot(path=str(work / "native-custom-dark.png"))
        embedded.locator("#native-preset-picker").click()
        assert embedded.locator("#native-preset-picker").evaluate("node=>node.matches(':open')")
        embedded.screenshot(path=str(work / "native-custom-picker-dark.png"))
        embedded.keyboard.press("Escape")
        embedded.locator("#panel-usage").scroll_into_view_if_needed()
        expect(embedded.locator("#usage-requests")).to_have_text("1")
        assert embedded.evaluate("document.documentElement.scrollWidth===innerWidth")
        embedded.screenshot(path=str(work / "usage-compact.png"))
        embedded.close()

        hub = browser.new_page(viewport={"width": 560, "height": 630})
        hub.on("pageerror", lambda error: errors.append(str(error)))
        hub.route("**/hub-fixture", lambda route: route.fulfill(body="<html><body></body></html>", content_type="text/html"))
        hub.goto(base + "/hub-fixture")
        hub.evaluate(
            """id=>{
              history.replaceState(null,'','/c/'+id);
              document.body.replaceChildren();
              const sidebar=document.createElement('aside');
              sidebar.dataset.testid='sidebar';
              const input=document.createElement('textarea');
              input.setAttribute('aria-label','Message input');
              input.placeholder='Ask anything';
              input.style.cssText='display:block;width:100%;padding:4px 6px;background:transparent;color:inherit;border:0;resize:none;box-sizing:border-box;font:inherit';
              const selector=document.createElement('button');
              selector.dataset.testid='model-selector-trigger';
              selector.textContent='Gemini';
              selector.style.cssText='background:transparent;color:inherit;border:0;padding:4px 6px;font:inherit';
              const composer=document.createElement('section');
              composer.className='surface-composer-card';
              composer.style.cssText='position:relative;border-radius:16px;margin:8px 0;padding:8px;background:#202328;color:#f3f4f6;font:14px Segoe UI, sans-serif';
              const row=document.createElement('div');
              row.style.cssText='display:flex;align-items:center';
              const modelWrapper=document.createElement('div');
              modelWrapper.append(selector);
              row.append(modelWrapper);
              composer.append(input,row);
              document.body.append(sidebar,composer);
              window.row={status:2,annotations:{title:'Fixture conversation'}};
              window.quotaReads=0;
              window.quotaFraction=0.4;
              const value={
                store:{getState:()=>({trajectorySummaries:{summaries:{[id]:window.row}}})},
                retrieveUserQuotaSummary:async()=>{
                  window.quotaReads++;
                  if(window.holdQuota) await new Promise(resolve=>window.releaseQuota=resolve);
                  return {response:{groups:[{displayName:'Gemini',
                    buckets:[{bucketId:'gemini-5h',window:'5h',remainingFraction:window.quotaFraction}]}]}};
                }
              };
              input['__reactFiber$fixture']={memoizedProps:{value}};
              window.hubCalls=[];
              window.__agcCommand=raw=>window.hubCalls.push(JSON.parse(raw));
            }""", conversation
        )
        runtime = (root / "src/integration/runtime.js").read_text(encoding="utf-8")
        hub.evaluate("(" + runtime + ")({origin:location.origin,telemetryEnabled:false})")
        expect(hub.locator("#agc-sidebar-quota-card")).to_have_count(0)
        assert hub.evaluate("window.hubCalls.length") == 0
        hub.evaluate("window.__agcSettingsBridge.update({telemetryEnabled:true})")
        expect(hub.locator("#agc-sidebar-quota-card")).to_contain_text("Đang chạy")
        card = hub.locator("#agc-sidebar-quota-card")
        expect(card).to_contain_text("Chưa có dữ liệu quota")
        hub.evaluate("""()=>{
          const now = Date.now();
          window.__agcSettingsBridge.setQuota({sources:[
            {source:'antigravity', observedAt:now, groups:[{name:'Gemini Models',buckets:[
              {window:'weekly',remainingPercent:100,resetAt:now+86400000},
              {window:'5h',remainingPercent:100,resetAt:now+3600000}
            ]}]},
            {source:'codex', observedAt:now, groups:[{name:'Codex',buckets:[
              {window:'5h',remainingPercent:48,resetAt:now+3600000},
              {window:'weekly',remainingPercent:76,resetAt:now+86400000}
            ]}]}
          ]});
        }""")
        expect(card.locator(".quota-bucket")).to_have_count(4)
        expect(card.locator(".quota-bucket").first).to_contain_text("5 giờ")
        expect(card.locator(".quota-bucket").nth(2)).to_contain_text("48%")
        expect(card.locator(".hud")).to_have_css("background-color", "rgb(21, 28, 39)")
        assert card.evaluate("element=>element.scrollWidth===element.clientWidth")
        hub.evaluate("document.querySelector('aside').style.width='252px'")
        hub.evaluate("document.querySelector('#agc-sidebar-quota-card').shadowRoot.querySelector('#sessions').hidden=true")
        card.screenshot(path=str(work / "quota-hud-dark.png"))
        hub.evaluate("document.querySelector('#agc-sidebar-quota-card').shadowRoot.querySelector('#sessions').hidden=false")
        hub.evaluate("document.documentElement.classList.add('light');window.__agcSettingsBridge.update({telemetryEnabled:true,preset:{mode:'light'}})")
        expect(card.locator(".hud")).to_have_css("background-color", "rgb(249, 251, 253)")
        hub.evaluate("""()=>window.__agcSettingsBridge.setQuota({sources:[
          {source:'codex',observedAt:Date.now()-3600000,groups:[{name:'Codex',buckets:[
            {window:'5h',remainingPercent:0,resetAt:0,stale:true}
          ]}]}
        ]})""")
        expect(card.locator(".quota-bucket")).to_contain_text("0%")
        expect(card.locator(".quota-bucket")).to_contain_text("Dữ liệu cũ")
        card.get_by_role("button", name="Làm mới quota").click()
        assert hub.evaluate("window.hubCalls.some(cmd=>cmd.type==='quota-refresh')")
        hub.evaluate("window.holdQuota=true;window.quotaFraction=0.43")
        baseline = hub.evaluate("window.quotaReads")
        hub.wait_for_function("count=>window.quotaReads>count", arg=baseline, timeout=1500)
        hub.wait_for_timeout(1250)
        assert hub.evaluate("window.quotaReads") == baseline + 1
        hub.evaluate("window.holdQuota=false;window.releaseQuota()")
        hub.wait_for_function("()=>window.hubCalls.some(cmd=>cmd.type==='quota-update' && cmd.groups[0].buckets[0].remainingFraction===0.43)", timeout=1500)
        baseline = hub.evaluate("window.quotaReads")
        hub.wait_for_function("count=>window.quotaReads>count", arg=baseline, timeout=1500)


        hub.evaluate("""()=>{
          window.__agcSettingsBridge.setQuota({sources:[
            { source:'antigravity', observedAt:Date.now()+2000, groups:[
              {name:'Gemini Models',buckets:[{window:'5h',remainingPercent:94},{window:'weekly',remainingPercent:77}]},
              {name:'Claude / GPT',buckets:[{window:'5h',remainingPercent:32}]}
            ]},
            { source:'codex', observedAt:Date.now(), groups:[{name:'Codex',buckets:[{window:'5h',remainingPercent:2}]}] }
          ]});
        }""")
        hub.evaluate("""id=>window.__agcSettingsBridge.setSessionMetrics(id,{
          model:'Gemini',usedTokens:100,maxTokens:200,compactions:1,totals:{requests:1,inputTokens:100,outputTokens:20,cacheReadTokens:0,tokensPerSec:63.2}
        })""", conversation)
        metrics = hub.locator("#agc-context-indicator")
        expect(metrics.locator('[data-kind="context"]')).to_contain_text("50%")
        expect(metrics.locator('[data-kind="context"]')).to_have_css("color", "rgb(243, 244, 246)")
        expect(metrics.locator('[data-kind="quota"]')).to_have_text("94% / 77%")
        expect(metrics.locator('[data-kind="speed"]')).to_contain_text("tok/s")
        assert "63,2" in metrics.locator('[data-kind="speed"]').inner_text()
        expect(hub.locator("#agc-context-indicator")).to_contain_text("50%")
        expect(hub.locator("#agc-context-indicator")).to_contain_text("Nén 1")
        assert hub.evaluate("""()=>{
          const model = document.querySelector('[data-testid="model-selector-trigger"]');
          const chip = document.querySelector('#agc-context-indicator');
          const a = model.getBoundingClientRect(), b = chip.getBoundingClientRect();
          return model.parentElement.nextElementSibling === chip &&
            b.left - a.right >= 6 && Math.abs(a.top + a.height / 2 - b.top - b.height / 2) <= 1;
        }""")
        beam = hub.locator("#agc-composer-beam")
        expect(beam).to_be_visible()
        expect(beam).to_have_css("pointer-events", "none")
        assert beam.evaluate("node=>getComputedStyle(node).animationName") != "none"
        hub.emulate_media(reduced_motion="reduce")
        expect(beam).to_have_css("animation-name", "none")
        hub.emulate_media(reduced_motion="no-preference")
        composer = hub.locator(".surface-composer-card")
        composer.screenshot(path=str(work / "composer-working.png"))
        composer.evaluate("node=>{ node.className='fixture-composer'; node.replaceChildren(...node.children); }")
        expect(hub.locator(".fixture-composer > #agc-composer-beam")).to_be_visible()
        expect(hub.locator("#agc-context-indicator")).to_be_visible()
        hub.evaluate("""()=>{
          window.modelTrigger = document.querySelector('[data-testid="model-selector-trigger"]');
          window.modelTrigger.textContent = 'Claude';
        }""")
        expect(metrics.locator('[data-kind="quota"]')).to_have_text("32% / —")
        hub.evaluate("window.modelTrigger.textContent='Unknown model'")
        expect(metrics.locator('[data-kind="quota"]')).to_have_text("— / —")
        hub.evaluate("""id=>window.__agcSettingsBridge.setSessionMetrics(id,{
          model:'Gemini',usedTokens:null,maxTokens:null,latestInputTokens:900,compactions:0
        })""", conversation)
        expect(metrics.locator('[data-kind="context"]')).to_contain_text("900 token")
        expect(metrics.locator('[data-kind="context"]')).not_to_contain_text("%")
        expect(metrics.locator('[data-kind="speed"]')).to_have_text("— tok/s")
        hub.evaluate("window.row={status:4,waitingSteps:[{}],annotations:{title:'Fixture conversation'}}")
        expect(hub.locator("#agc-sidebar-quota-card")).to_contain_text("Chờ duyệt")
        expect(beam).to_have_count(0)
        hub.evaluate("window.row={status:1,latestExecutorTerminationReason:1,annotations:{title:'Fixture conversation'}}")
        expect(hub.locator("#agc-sidebar-quota-card")).to_contain_text("Hoàn tất")
        assert hub.evaluate("localStorage.getItem('__agc_gemini_quota')===null")
        hub.evaluate("Object.defineProperty(document,'hidden',{configurable:true,value:true});document.dispatchEvent(new Event('visibilitychange'))")
        expect(hub.locator("#agc-sidebar-quota-card")).to_have_count(0)
        count = hub.evaluate("window.hubCalls.length")
        hub.wait_for_timeout(2200)
        assert hub.evaluate("window.hubCalls.length") == count
        hub.evaluate("Object.defineProperty(document,'hidden',{configurable:true,value:false});document.dispatchEvent(new Event('visibilitychange'))")
        expect(hub.locator("#agc-sidebar-quota-card")).to_have_count(1)

        hub.evaluate("""()=> {
          window.__agcSettingsBridge.update({telemetryEnabled:true,wallpaper:{enabled:true}});
          document.documentElement.dataset.theme = 'light';
          document.documentElement.style.setProperty('--background', '#f9fafb');
          document.documentElement.style.setProperty('--foreground', '#18181b');
          document.body.insertAdjacentHTML('beforeend',
            '<div id="settings-fixture" role="dialog" aria-label="Settings" style="position:absolute;inset:0;width:800px">'+
            '<div data-split-root style="display:flex;height:100%">'+
            '<aside data-testid="settings-sidebar" style="width:160px"><div><div>'+
            '<button data-testid="settings-nav-item-General" class="bg-sidebar-secondary"><span>General</span></button>'+
            '</div></div></aside><main style="flex:1;font-family:Verdana"><h2>Appearance</h2></main></div></div>');
        }""")
        modal = hub.get_by_role("dialog", name="Settings")
        tab = modal.get_by_role("button", name="Custom")
        tab.click()
        expect(tab).to_have_attribute("aria-current", "page")
        expect(hub.locator("#antigravity-custom-wallpaper")).to_have_css("visibility", "visible")
        expect(modal.get_by_role("heading", name="Custom")).to_be_visible()
        assert hub.evaluate("window.hubCalls.some(cmd=>cmd.type==='settings-tab-open' && cmd.appearance.mode==='light' && cmd.appearance.background==='#f9fafb' && cmd.appearance.font==='Verdana')")
        hub.evaluate("""()=> {
          document.documentElement.dataset.theme = 'dark';
          document.documentElement.style.setProperty('--background', '#101114');
        }""")
        hub.wait_for_function("window.hubCalls.some(cmd=>cmd.type==='settings-tab-bounds' && cmd.appearance.mode==='dark' && cmd.appearance.background==='#101114')")
        modal.get_by_role("button", name="General").click()
        expect(modal.get_by_role("heading", name="Appearance")).to_be_visible()
        assert hub.evaluate("window.hubCalls.some(cmd=>cmd.type==='settings-tab-close')")
        hub.evaluate("window.__agcCleanup()")
        expect(hub.locator("#agc-sidebar-quota-card")).to_have_count(0)
        expect(hub.locator("#agc-context-indicator")).to_have_count(0)
        assert not errors, errors
        browser.close()
finally:
    server.shutdown()
    server.server_close()

print("Telemetry, preset, media and sidebar UI fixtures passed.")
