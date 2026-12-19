#!/bin/bash
set -eu
id=$(cat work/simid)
mkdir -p work/fixture
cp -R App project.yml work/fixture/
cd work/fixture
python3 - <<'PY'
p='App/Main.swift'
capture=open('App/capture.js').read().replace("location.origin !== 'https://chatgpt.com' || ","").replace('const devices = navigator.mediaDevices;', 'const devices = {getUserMedia:()=>{throw Error("unexpected mic request")}};')
open('App/frame.html','w').write(open('../../Tests/frame.html').read().replace('/*CAPTURE*/',capture))
# Keep the diagnostic session active through the fixture navigation.
s=open(p).read().replace('        web.load(URLRequest(url:URL(string:"https://chatgpt.com")!))','''        active = true
        web.loadHTMLString(try! String(contentsOf:Bundle.main.url(forResource:"frame",withExtension:"html")!,encoding:.utf8),baseURL:nil)''').replace('"document.visibilityState",in:nil,in:.defaultClient','"[document.visibilityState,window.result].join(\' \')",in:nil,in:.page')
open(p,"w").write(s.replace("if active {end()}","trace(\"navigation\")"))
PY
xcodegen generate
xcodebuild -quiet -scheme StandardVoice -destination "platform=iOS Simulator,id=$id" -derivedDataPath ../sim-build build > ../simlog 2>&1 || { head -c 500 ../simlog; exit 1; }
xcrun simctl install "$id" ../sim-build/Build/Products/Debug-iphonesimulator/StandardVoice.app
xcrun simctl launch "$id" com.example.pocketturn
