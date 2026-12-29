package main

import (
	"net/url"
	"runtime"
	"strings"
	"sync"
	"unsafe"

	"github.com/ebitengine/purego"
	"github.com/ebitengine/purego/objc"
)

// Das Fenster am Mac: eine normale App mit Menü und Symbol im Dock, die Oberfläche läuft darin in WebKit.
// Angesprochen wird es über purego statt cgo, so baut build.sh die App auch unter Linux.

type (
	point struct{ X, Y float64 }
	size  struct{ Width, Height float64 }
	rect  struct {
		Origin point
		Size   size
	}
)

// AppKit verlangt den ersten Thread des Programms.
func init() { runtime.LockOSThread() }

func sel(name string) objc.SEL { return objc.RegisterName(name) }

func class(name string) objc.ID { return objc.ID(objc.GetClass(name)) }

func text(s string) objc.ID { return class("NSString").Send(sel("stringWithUTF8String:"), s) }

func link(s string) objc.ID { return class("NSURL").Send(sel("URLWithString:"), text(s)) }

// answerBlock ruft einen Block auf, den macOS übergeben hat. purego kann das nur mit eigenen.
func answerBlock(block objc.Block, value uintptr) {
	type layout struct {
		_      uintptr
		_      [2]uint32
		invoke uintptr
	}
	purego.SyscallN((*(**layout)(unsafe.Pointer(&block))).invoke, uintptr(block), value)
}

var mac struct {
	app, window, view, delegate objc.ID
	address                     string
	leaving                     bool
	activity                    objc.ID
}

// chooseFiles zeigt die Auswahl von macOS und liefert die Dateien als NSArray, bei „Abbrechen“ nichts. Tests ersetzen sie.
var chooseFiles = func(several bool) objc.ID {
	panel := class("NSOpenPanel").Send(sel("openPanel"))
	panel.Send(sel("setAllowsMultipleSelection:"), several)
	panel.Send(sel("setCanChooseDirectories:"), false)
	const ok = 1
	if objc.Send[int](panel, sel("runModal")) != ok {
		return 0
	}
	return panel.Send(sel("URLs"))
}

// openWindow zeigt die Oberfläche und kehrt nicht zurück: macOS beendet das Programm, vorher läuft atEnd.
func openWindow(address string) error {
	for _, name := range []string{"AppKit", "WebKit"} {
		if _, err := purego.Dlopen("/System/Library/Frameworks/"+name+".framework/"+name, purego.RTLD_GLOBAL|purego.RTLD_LAZY); err != nil {
			return err
		}
	}
	mac.address = address
	kind, err := objc.RegisterClass("BastionUploadDelegate", objc.GetClass("NSObject"), nil, nil, []objc.MethodDef{
		{Cmd: sel("applicationDidFinishLaunching:"), Fn: func(objc.ID, objc.SEL, objc.ID) { buildWindow() }},
		{Cmd: sel("applicationShouldTerminateAfterLastWindowClosed:"), Fn: func(objc.ID, objc.SEL, objc.ID) bool { return true }},
		{Cmd: sel("applicationSupportsSecureRestorableState:"), Fn: func(objc.ID, objc.SEL, objc.ID) bool { return true }},
		{Cmd: sel("applicationShouldTerminate:"), Fn: func(objc.ID, objc.SEL, objc.ID) uint {
			if mayLeave() {
				return 1
			}
			return 0
		}},
		{Cmd: sel("applicationWillTerminate:"), Fn: func(objc.ID, objc.SEL, objc.ID) { atEnd() }},
		{Cmd: sel("windowShouldClose:"), Fn: func(objc.ID, objc.SEL, objc.ID) bool { return mayLeave() }},
		{Cmd: sel("zoom:"), Fn: func(_ objc.ID, _ objc.SEL, item objc.ID) { zoom(objc.Send[int](item, sel("tag"))) }},
		{Cmd: sel("webView:decidePolicyForNavigationAction:decisionHandler:"), Fn: func(_ objc.ID, _ objc.SEL, _, action objc.ID, decide objc.Block) {
			// In das Fenster kommt nur die eigene Oberfläche.
			target, allow := addressOf(action), 0
			if own, err := url.Parse(mac.address); err == nil && target != nil && target.Scheme == "http" && target.Host == own.Host {
				allow = 1
			}
			answerBlock(decide, uintptr(allow))
		}},
		{Cmd: sel("webView:createWebViewWithConfiguration:forNavigationAction:windowFeatures:"), Fn: func(_ objc.ID, _ objc.SEL, _, _, action, _ objc.ID) objc.ID {
			if target := addressOf(action); target != nil && target.Scheme == "https" {
				openOutside(target.String())
			}
			return 0
		}},
		{Cmd: sel("webView:runOpenPanelWithParameters:initiatedByFrame:completionHandler:"), Fn: func(_ objc.ID, _ objc.SEL, _, parameters, _ objc.ID, done objc.Block) {
			answerBlock(done, uintptr(chooseFiles(objc.Send[bool](parameters, sel("allowsMultipleSelection")))))
		}},
		{Cmd: sel("webViewWebContentProcessDidTerminate:"), Fn: func(objc.ID, objc.SEL, objc.ID) {
			sending.Store(false)
			keepAwake(false)
			load()
		}},
		{Cmd: sel("order:"), Fn: func(_ objc.ID, _ objc.SEL, what objc.ID) { order(objc.Send[string](what, sel("UTF8String"))) }},
	})
	if err != nil {
		return err
	}
	pool := class("NSAutoreleasePool").Send(sel("new"))
	mac.app = class("NSApplication").Send(sel("sharedApplication"))
	mac.delegate = objc.ID(kind).Send(sel("new"))
	mac.app.Send(sel("setActivationPolicy:"), 0)
	mac.app.Send(sel("setDelegate:"), mac.delegate)
	mac.app.Send(sel("setMainMenu:"), menu())
	pool.Send(sel("drain"))
	mac.app.Send(sel("run"))
	return nil
}

// openOutside öffnet eine Seite im Browser. Tests ersetzen es.
var openOutside = func(address string) {
	class("NSWorkspace").Send(sel("sharedWorkspace")).Send(sel("openURL:"), link(address))
}

// order nimmt im Testbau Befehle an, sonst nichts.
var order = func(string) {}

func buildWindow() {
	area := rect{Size: size{1240, 900}}
	settings := class("WKWebViewConfiguration").Send(sel("new"))
	// Nichts von der Oberfläche auf die Platte schreiben, was bleiben soll, merkt sich das Programm selbst.
	settings.Send(sel("setWebsiteDataStore:"), class("WKWebsiteDataStore").Send(sel("nonPersistentDataStore")))
	mac.view = class("WKWebView").Send(sel("alloc")).Send(sel("initWithFrame:configuration:"), area, settings)
	mac.view.Send(sel("setNavigationDelegate:"), mac.delegate)
	mac.view.Send(sel("setUIDelegate:"), mac.delegate)

	const titled, closable, miniaturizable, resizable, buffered = 1, 2, 4, 8, 2
	mac.window = class("NSWindow").Send(sel("alloc")).Send(sel("initWithContentRect:styleMask:backing:defer:"), area, titled|closable|miniaturizable|resizable, buffered, false)
	mac.window.Send(sel("setReleasedWhenClosed:"), false)
	mac.window.Send(sel("setTitle:"), text(appName))
	mac.window.Send(sel("setContentMinSize:"), size{720, 480})
	mac.window.Send(sel("setTabbingMode:"), 2) // keine Reiter
	mac.window.Send(sel("setDelegate:"), mac.delegate)
	mac.window.Send(sel("setContentView:"), mac.view)
	mac.window.Send(sel("center"))
	mac.window.Send(sel("setFrameAutosaveName:"), text("main")) // Größe und Platz merkt sich macOS
	load()
	mac.window.Send(sel("makeKeyAndOrderFront:"), objc.ID(0))
	mac.window.Send(sel("makeFirstResponder:"), mac.view)
	mac.app.Send(sel("activateIgnoringOtherApps:"), true)
}

func load() {
	mac.view.Send(sel("loadRequest:"), class("NSURLRequest").Send(sel("requestWithURL:"), link(mac.address)))
}

func addressOf(action objc.ID) *url.URL {
	target := action.Send(sel("request")).Send(sel("URL"))
	if target == 0 {
		return nil
	}
	u, err := url.Parse(objc.Send[string](target.Send(sel("absoluteString")), sel("UTF8String")))
	if err != nil {
		return nil
	}
	return u
}

// mayLeave fragt nach, wenn noch ein Upload läuft.
func mayLeave() bool {
	if mac.leaving || !sending.Load() {
		return true
	}
	alert := class("NSAlert").Send(sel("new"))
	alert.Send(sel("setMessageText:"), text("Der Upload läuft noch"))
	alert.Send(sel("setInformativeText:"), text("Beendest du jetzt, fehlen die übrigen Skripte in der Community. Du kannst sie später noch einmal laden und hochladen."))
	alert.Send(sel("addButtonWithTitle:"), text("Weiter hochladen"))
	alert.Send(sel("addButtonWithTitle:"), text("Trotzdem beenden"))
	const second = 1001
	mac.leaving = objc.Send[int](alert, sel("runModal")) == second
	return mac.leaving
}

func zoom(step int) {
	now := 1.0
	if step != 0 {
		now = min(max(objc.Send[float64](mac.view, sel("pageZoom"))+float64(step)*0.1, 0.5), 3)
	}
	mac.view.Send(sel("setPageZoom:"), now)
}

// keepAwake hält den Mac während eines Uploads wach. Sonst bremst macOS das Programm, sobald das Fenster verdeckt ist.
func keepAwake(on bool) {
	class("NSOperationQueue").Send(sel("mainQueue")).Send(sel("addOperationWithBlock:"), awakeBlock(on))
}

var (
	awakeLock   sync.Mutex
	awakeBlocks = map[bool]objc.Block{}
)

func awakeBlock(on bool) objc.Block {
	awakeLock.Lock()
	defer awakeLock.Unlock()
	if awakeBlocks[on] == 0 {
		awakeBlocks[on] = objc.NewBlock(func(objc.Block) {
			info := class("NSProcessInfo").Send(sel("processInfo"))
			if mac.activity != 0 {
				info.Send(sel("endActivity:"), mac.activity)
				mac.activity.Send(sel("release"))
				mac.activity = 0
			}
			if on {
				const userInitiated = 0x00FFFFFF
				mac.activity = info.Send(sel("beginActivityWithOptions:reason:"), uint64(userInitiated), text("Upload läuft")).Send(sel("retain"))
			}
		})
	}
	return awakeBlocks[on]
}

// menu baut die Menüleiste. Ohne „Bearbeiten“ gingen auch Cmd + C und Cmd + V nicht.
func menu() objc.ID {
	const command, shift, option, control = 1 << 20, 1 << 17, 1 << 19, 1 << 18
	type entry struct {
		title, action, key string
		with               uint
		tag                int
	}
	bar := class("NSMenu").Send(sel("new"))
	add := func(title string, entries ...entry) objc.ID {
		list := class("NSMenu").Send(sel("alloc")).Send(sel("initWithTitle:"), text(title))
		for _, e := range entries {
			if e.title == "" {
				list.Send(sel("addItem:"), class("NSMenuItem").Send(sel("separatorItem")))
				continue
			}
			item := list.Send(sel("addItemWithTitle:action:keyEquivalent:"), text(e.title), sel(e.action), text(e.key))
			item.Send(sel("setKeyEquivalentModifierMask:"), command|e.with)
			item.Send(sel("setTag:"), e.tag)
			if strings.HasPrefix(e.action, "zoom:") {
				item.Send(sel("setTarget:"), mac.delegate)
			}
		}
		holder := class("NSMenuItem").Send(sel("new"))
		holder.Send(sel("setSubmenu:"), list)
		bar.Send(sel("addItem:"), holder)
		return list
	}
	add(appName, entry{title: "Über " + appName, action: "orderFrontStandardAboutPanel:"}, entry{},
		entry{title: appName + " ausblenden", action: "hide:", key: "h"}, entry{title: "Andere ausblenden", action: "hideOtherApplications:", key: "h", with: option}, entry{title: "Alle einblenden", action: "unhideAllApplications:"}, entry{},
		entry{title: appName + " beenden", action: "terminate:", key: "q"})
	add("Bearbeiten", entry{title: "Widerrufen", action: "undo:", key: "z"}, entry{title: "Wiederholen", action: "redo:", key: "z", with: shift}, entry{},
		entry{title: "Ausschneiden", action: "cut:", key: "x"}, entry{title: "Kopieren", action: "copy:", key: "c"}, entry{title: "Einsetzen", action: "paste:", key: "v"}, entry{title: "Alles auswählen", action: "selectAll:", key: "a"})
	add("Darstellung", entry{title: "Originalgröße", action: "zoom:", key: "0"}, entry{title: "Größer", action: "zoom:", key: "+", tag: 1}, entry{title: "Kleiner", action: "zoom:", key: "-", tag: -1}, entry{},
		entry{title: "Vollbild", action: "toggleFullScreen:", key: "f", with: control})
	mac.app.Send(sel("setWindowsMenu:"), add("Fenster", entry{title: "Schließen", action: "performClose:", key: "w"}, entry{title: "Im Dock ablegen", action: "performMiniaturize:", key: "m"}, entry{title: "Zoomen", action: "performZoom:"}))
	return bar
}
