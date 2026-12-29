//go:build dev

package main

import (
	"bufio"
	"fmt"
	"os"
	"strconv"
	"strings"
	"time"

	"github.com/ebitengine/purego/objc"
)

// Nur für Tests: zeigt das echte Fenster und nimmt Befehle über die Eingabe an. Playwright kann WebKit in einer App nicht steuern.
//
//	js <ausdruck>   führt JavaScript in der Oberfläche aus und gibt das Ergebnis als JSON aus
//	menu <befehl>   schickt einen Menübefehl wie copy: an das Fenster
//	menu panel      öffnet die echte Dateiauswahl, cancel bricht sie ab
//	press <code>    beantwortet ein offenes Fenster von macOS
//	state           sagt, ob ein solches Fenster offen ist und ob der Mac wach gehalten wird
func init() {
	if os.Getenv("REAL_WINDOW") == "" {
		return
	}
	window = func(address string) error {
		go func() {
			for mac.window == 0 {
				time.Sleep(100 * time.Millisecond)
			}
			for lines := bufio.NewScanner(os.Stdin); lines.Scan(); {
				mac.delegate.Send(sel("performSelectorOnMainThread:withObject:waitUntilDone:"), sel("order:"), class("NSString").Send(sel("alloc")).Send(sel("initWithUTF8String:"), lines.Text()), false)
			}
		}()
		return openWindow(address)
	}
	openOutside = func(address string) { fmt.Println("outside " + address) }
	panel := chooseFiles
	if pick := os.Getenv("PICK"); pick != "" {
		chooseFiles = func(several bool) objc.ID {
			list := class("NSMutableArray").Send(sel("array"))
			for _, path := range strings.Split(pick, ":") {
				list.Send(sel("addObject:"), class("NSURL").Send(sel("fileURLWithPath:"), text(path)))
			}
			fmt.Fprintln(os.Stderr, "Auswahl:", pick, "mehrere:", several)
			return list
		}
	}
	order = func(line string) {
		what, value, _ := strings.Cut(line, " ")
		switch what {
		case "js":
			var done objc.Block
			done = objc.NewBlock(func(_ objc.Block, result, problem objc.ID) {
				if problem != 0 {
					fmt.Println("error " + objc.Send[string](problem.Send(sel("description")), sel("UTF8String")))
				} else {
					fmt.Println("result " + objc.Send[string](result, sel("UTF8String")))
				}
			})
			mac.view.Send(sel("callAsyncJavaScript:arguments:inFrame:inContentWorld:completionHandler:"), text("return JSON.stringify(await ("+value+")) ?? 'null'"), objc.ID(0), objc.ID(0), class("WKContentWorld").Send(sel("pageWorld")), done)
		case "menu":
			// Erst danach ausführen, eine Rückfrage hielte sonst alle weiteren Befehle auf.
			mac.delegate.Send(sel("performSelector:withObject:afterDelay:"), sel("order:"), text("now "+value), 0.0)
			fmt.Println("result true")
		case "now":
			if value == "panel" {
				if panel(true) != 0 {
					fmt.Println("error Auswahl trotz Abbrechen")
				}
			} else if !objc.Send[bool](mac.app, sel("sendAction:to:from:"), sel(value), objc.ID(0), objc.ID(0)) {
				fmt.Println("error Niemand nimmt " + value)
			}
		case "cancel":
			mac.app.Send(sel("modalWindow")).Send(sel("cancel:"), objc.ID(0))
			fmt.Println("result true")
		case "press":
			code, _ := strconv.Atoi(value)
			mac.app.Send(sel("stopModalWithCode:"), code)
			fmt.Println("result true")
		case "state":
			fmt.Printf("result {\"modal\":%t,\"awake\":%t,\"title\":%q}\n", mac.app.Send(sel("modalWindow")) != 0, mac.activity != 0, objc.Send[string](mac.window.Send(sel("title")), sel("UTF8String")))
		}
	}
}
