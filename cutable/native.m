#import <Cocoa/Cocoa.h>
#import <WebKit/WebKit.h>
#import <JavaScriptCore/JavaScriptCore.h>
#import <objc/runtime.h>

// 弹窗上的字照旧写中文，由 words.rs 按界面语言查词典。
extern char *cutable_word(const char *zh);
static NSString *W(NSString *zh) {
    char *text = cutable_word(zh.UTF8String);
    NSString *word = [NSString stringWithUTF8String:text];
    free(text);
    return word;
}

void configure_webview(void *webview) {
    WKWebView *view = (__bridge WKWebView *)webview;
    // 页面还没画出来时跟随窗口外观。清掉 Wry 固定的回弹底色，加载后交给网页自己的主题。
    view.window.backgroundColor = [NSColor colorWithName:nil dynamicProvider:^NSColor *(NSAppearance *appearance) {
        NSString *name = [appearance bestMatchFromAppearancesWithNames:@[NSAppearanceNameAqua, NSAppearanceNameDarkAqua]];
        CGFloat c = [name isEqualToString:NSAppearanceNameDarkAqua] ? 32. / 255. : 1.;
        return [NSColor colorWithSRGBRed:c green:c blue:c alpha:1.];
    }];
    view.underPageBackgroundColor = nil;
    if (@available(macOS 12.3, *)) view.configuration.preferences.elementFullscreenEnabled = YES;
}

// 只给正常加载且已在前台的窗口键盘焦点，避免 set_focus() 激活后台应用。
bool show_initial_window(void *webview, bool loaded) {
    WKWebView *view = (__bridge WKWebView *)webview;
    NSWindow *window = view.window;
    if (loaded && NSApp.active) {
        [window makeKeyAndOrderFront:nil];
        [window makeFirstResponder:view];
        return true;
    }
    [window orderFront:nil];
    return false;
}

// 改窗口大小、退出全屏时，AppKit 先复原标题栏并排好按钮，Tao 再把它拉到 100% 的高度。
// 只在 Tao 拉完后接着调整，早了会打乱 AppKit 排按钮。
// 视频全屏时网页在另一个窗口里，所以主窗口只在启动时认一次。
void align_buttons(void *webview, double inset, double offset) {
    static CGFloat base, extra;
    static NSWindow *window;
    static NSView *bar;
    extra = offset;
    void (^place)(void) = ^{
        if (!bar || (window.styleMask & NSWindowStyleMaskFullScreen)) return;
        NSRect rect = bar.frame;
        rect.size.height = base + extra;
        rect.origin.y = NSHeight(window.frame) - rect.size.height;
        bar.frame = rect;
    };
    if (!bar) {
        window = ((__bridge WKWebView *)webview).window;
        NSButton *close = [window standardWindowButton:NSWindowCloseButton];
        bar = close.superview.superview;
        base = NSHeight(close.frame) + inset;
        bar.postsFrameChangedNotifications = YES;
        [NSNotificationCenter.defaultCenter addObserverForName:NSViewFrameDidChangeNotification
            object:bar queue:nil usingBlock:^(NSNotification *note) {
                if (extra && NSHeight(bar.frame) == base) place();
            }];
    }
    place();
}

// 大家按 ⌘+ 时多半不按 Shift，系统收到的是 ⌘=。菜单里只显示 ⌘+，另放一个看不见的同样接住。
void accept_plain_plus(void) {
    for (NSMenuItem *top in NSApp.mainMenu.itemArray) {
        for (NSMenuItem *item in top.submenu.itemArray.copy) {
            if (![item.keyEquivalent isEqualToString:@"+"]) continue;
            NSMenuItem *twin = [[NSMenuItem alloc] initWithTitle:item.title action:item.action keyEquivalent:@"="];
            twin.target = item.target;
            twin.hidden = YES;
            twin.allowsKeyEquivalentWhenHidden = YES;
            [top.submenu insertItem:twin atIndex:[top.submenu indexOfItem:item] + 1];
        }
    }
}

// 自动填充、听写、窗口排列是系统往菜单里加的，全屏那项每次打开菜单都会被系统改名，写的都是英文。
// 中文界面换成苹果自己的译文，换回英文时还原。macOS 15.4 以前取不到译文，就留着英文。
static bool menuChinese;
static NSString *appleWord(NSString *en) {
    if (@available(macOS 15.4, *)) {
        NSBundle *kit = [NSBundle bundleForClass:NSApplication.class];
        for (NSString *table in @[@"MenuCommands", @"InputManager", @"DictationManager"]) {
            NSString *zh = [kit localizedStringForKey:en value:nil table:table localizations:@[@"zh-Hans"]];
            if (![zh isEqualToString:en]) return zh;
        }
    }
    return nil;
}
static void speakItem(NSMenuItem *item) {
    static char original;
    for (NSMenuItem *sub in item.submenu.itemArray) speakItem(sub);
    if (!item.title.length) return;
    NSString *zh = nil;
    if (menuChinese) {
        zh = appleWord(item.title);
        if (zh) objc_setAssociatedObject(item, &original, item.title, OBJC_ASSOCIATION_COPY);
    } else {
        NSString *en = objc_getAssociatedObject(item, &original);
        if (en && [item.title isEqualToString:appleWord(en)]) zh = en;
    }
    if (!zh) return;
    item.title = zh;
    item.submenu.title = zh;
}
void speak_system_menu(bool chinese) {
    static bool watching, busy;
    menuChinese = chinese;
    busy = true;
    for (NSMenuItem *top in NSApp.mainMenu.itemArray) speakItem(top);
    busy = false;
    if (watching) return;
    watching = true;
    for (NSNotificationName name in @[NSMenuDidAddItemNotification, NSMenuDidChangeItemNotification]) {
        [NSNotificationCenter.defaultCenter addObserverForName:name object:nil queue:nil usingBlock:^(NSNotification *note) {
            if (busy || !menuChinese) return;
            NSMenu *menu = note.object, *root = menu;
            while (root.supermenu) root = root.supermenu;
            NSInteger i = [note.userInfo[@"NSMenuItemIndex"] integerValue];
            if (root != NSApp.mainMenu || i < 0 || i >= menu.numberOfItems) return;
            busy = true;
            speakItem([menu itemAtIndex:i]);
            busy = false;
        }];
    }
}

// 电脑的首选语言是不是中文。没选过界面语言时跟着它。
bool system_chinese(void) {
    @autoreleasepool {
        return [NSLocale.preferredLanguages.firstObject hasPrefix:@"zh"];
    }
}

char *pick_folder(void) {
    @autoreleasepool {
        NSOpenPanel *panel = [NSOpenPanel openPanel];
        panel.canChooseDirectories = YES;
        panel.canChooseFiles = NO;
        panel.canCreateDirectories = YES;
        panel.allowsMultipleSelection = NO;
        panel.prompt = W(@"选择");
        return [panel runModal] == NSModalResponseOK ? strdup(panel.URL.fileSystemRepresentation) : NULL;
    }
}

int compare_names(const char *left, const char *right) {
    @autoreleasepool {
        NSString *a = [NSString stringWithUTF8String:left];
        NSString *b = [NSString stringWithUTF8String:right];
        return (int)[a compare:b options:NSNumericSearch range:NSMakeRange(0, a.length)
                         locale:[NSLocale localeWithLocaleIdentifier:@"zh_Hans_CN"]];
    }
}

char *volume_uuid(const char *path) {
    @autoreleasepool {
        NSString *uuid = nil;
        NSURL *url = [NSURL fileURLWithFileSystemRepresentation:path isDirectory:YES relativeToURL:nil];
        [url getResourceValue:&uuid forKey:NSURLVolumeUUIDStringKey error:nil];
        return uuid ? strdup(uuid.UTF8String) : NULL;
    }
}

// 仅在用户请求退出且仍有上传、导入在进行时显示。默认继续任务。
bool confirm_stop(bool installing) {
    NSAlert *alert = [[NSAlert alloc] init];
    alert.messageText = installing ? W(@"工具还在安装") : W(@"上传或导入还在进行");
    alert.informativeText = installing ? W(@"退出会停止进行中的任务，已装好的工具会保留。") : W(@"停止后会保留已完成的文件，退出后无法撤销移动。");
    [alert addButtonWithTitle:W(@"继续任务")];
    [alert addButtonWithTitle:W(@"停止并退出")];
    return [alert runModal] == NSAlertSecondButtonReturn;
}

// 有对话还在忙，退出前先问。
bool confirm_cutting(bool editing) {
    NSAlert *alert = [[NSAlert alloc] init];
    alert.messageText = editing ? W(@"正在剪，退出会停下") : W(@"正在忙，退出会停下");
    [alert addButtonWithTitle:editing ? W(@"接着剪") : W(@"继续任务")];
    [alert addButtonWithTitle:W(@"停下并退出")];
    return [alert runModal] == NSAlertSecondButtonReturn;
}

// 仅测试窗口使用。切到主线程由 Tauri 负责，回调只借用 NSData 的字节。
typedef void (*DriverReply)(void *, const void *, size_t, const char *, bool);

// 只从临时 HOME 下的测试驱动调用，外观覆盖严格限于当前 NSWindow。
void driver_appearance(void *webview, int mode) {
    NSWindow *window = ((__bridge WKWebView *)webview).window;
    window.appearance = mode == 0 ? nil : [NSAppearance appearanceNamed:
        mode == 1 ? NSAppearanceNameAqua : NSAppearanceNameDarkAqua];
}

// 用窗口点量原生按钮，页面自己的 DOM 和 WKWebView 截图都不包含它们。
void driver_chrome(void *webview, double bounds[4], int rgb[3]) {
    WKWebView *view = (__bridge WKWebView *)webview;
    NSWindow *window = view.window;
    NSButton *close = [window standardWindowButton:NSWindowCloseButton];
    NSButton *zoom = [window standardWindowButton:NSWindowZoomButton];
    NSRect left = [close convertRect:close.bounds toView:view];
    NSRect right = [zoom convertRect:zoom.bounds toView:view];
    bounds[0] = NSMinX(left);
    bounds[1] = NSMaxX(right);
    bounds[2] = view.isFlipped ? NSMidY(left) : NSHeight(view.bounds) - NSMidY(left);
    bounds[3] = NSHeight(left);
    [window.effectiveAppearance performAsCurrentDrawingAppearance:^{
        NSColor *color = [window.backgroundColor colorUsingColorSpace:NSColorSpace.sRGBColorSpace];
        rgb[0] = lround(color.redComponent * 255);
        rgb[1] = lround(color.greenComponent * 255);
        rgb[2] = lround(color.blueComponent * 255);
    }];
}

// 仅由测试驱动在主线程调用，无需辅助功能或系统事件权限。
void driver_front(void *webview) {
    NSWindow *window = ((__bridge WKWebView *)webview).window;
    if (window.miniaturized) [window deminiaturize:nil];
    [window makeKeyAndOrderFront:nil];
    [NSApp activateIgnoringOtherApps:YES];
}

// 直接把组合键交给本应用的菜单栏，返回有没有菜单项接住。
bool driver_key(const char *key, bool shift) {
    NSString *text = [NSString stringWithUTF8String:key];
    NSEvent *event = [NSEvent keyEventWithType:NSEventTypeKeyDown location:NSZeroPoint
        modifierFlags:NSEventModifierFlagCommand | (shift ? NSEventModifierFlagShift : 0)
        timestamp:NSProcessInfo.processInfo.systemUptime windowNumber:0 context:nil
        characters:text charactersIgnoringModifiers:text isARepeat:NO
        keyCode:[@{@"=":@24, @"+":@24, @"-":@27, @"0":@29}[text] unsignedShortValue]];
    return [NSApp.mainMenu performKeyEquivalent:event];
}

// 菜单栏现在的样子，每项是标题、快捷键、修饰键、动作。先照打开菜单那样更新一遍，系统会在这时改名。
static void listMenu(NSMenu *menu, NSMutableArray *all) {
    [menu update];
    for (NSMenuItem *item in menu.itemArray) {
        if (item.separatorItem || item.hidden) continue;
        [all addObject:@[item.title, item.keyEquivalent, @(item.keyEquivalentModifierMask),
            item.action && !item.submenu ? NSStringFromSelector(item.action) : @""]];
        if (item.submenu && item.submenu != NSApp.servicesMenu) listMenu(item.submenu, all);
    }
}
char *driver_menu(void) {
    NSMutableArray *all = [NSMutableArray array];
    listMenu(NSApp.mainMenu, all);
    NSData *data = [NSJSONSerialization dataWithJSONObject:all options:0 error:nil];
    return strndup(data.bytes, data.length);
}

// 只检查语法，不执行。表达式自动取值，多条语句可显式 return。避免出错重试时点击两次。
bool driver_is_expression(const char *code) {
    JSGlobalContextRef context = JSGlobalContextCreate(NULL);
    JSStringRef source = JSStringCreateWithUTF8CString(code);
    bool valid = JSCheckScriptSyntax(context, source, NULL, 1, NULL);
    JSStringRelease(source);
    JSGlobalContextRelease(context);
    return valid;
}

void driver_eval(void *webview, const char *script, void *ctx, DriverReply reply) {
    WKWebView *view = (__bridge WKWebView *)webview;
    if (@available(macOS 11.0, *)) {
        [view callAsyncJavaScript:[NSString stringWithUTF8String:script]
                        arguments:@{} inFrame:nil inContentWorld:WKContentWorld.pageWorld
                completionHandler:^(id value, NSError *error) {
            if (error || ![value isKindOfClass:NSString.class]) {
                NSString *reason = error ? [NSString stringWithFormat:@"%@ (%@ %ld)",
                    error.localizedDescription, error.domain, (long)error.code] : @"脚本没有返回 JSON";
                reply(ctx, NULL, 0, reason.description.UTF8String, false);
                return;
            }
            NSData *data = [value dataUsingEncoding:NSUTF8StringEncoding];
            reply(ctx, data.bytes, data.length, NULL, false);
        }];
    } else {
        reply(ctx, NULL, 0, "需要 macOS 11 或更新版本", false);
    }
}

// Overlay 的标题栏和页面重合，红绿灯属于 AppKit。只取自己窗口的三个按钮视图。
static bool addWindowButtons(NSImage *image, WKWebView *view) {
    NSWindow *window = view.window;
    if (!window || (window.styleMask & NSWindowStyleMaskFullScreen)) return false;
    NSArray *types = @[@(NSWindowCloseButton), @(NSWindowMiniaturizeButton), @(NSWindowZoomButton)];
    bool drawn = true;
    [image lockFocus];
    for (NSNumber *type in types) {
        NSButton *button = [window standardWindowButton:type.unsignedIntegerValue];
        if (!button || button.hiddenOrHasHiddenAncestor) { drawn = false; continue; }
        NSRect rect = [button convertRect:button.bounds toView:view];
        if (view.isFlipped) rect.origin.y = image.size.height - NSMaxY(rect);
        NSBitmapImageRep *rep = [button bitmapImageRepForCachingDisplayInRect:button.bounds];
        if (!rep) { drawn = false; continue; }
        [button cacheDisplayInRect:button.bounds toBitmapImageRep:rep];
        [rep drawInRect:rect fromRect:NSZeroRect operation:NSCompositingOperationSourceOver
                fraction:1.0 respectFlipped:NO hints:nil];
    }
    [image unlockFocus];
    return drawn;
}

void driver_snapshot(void *webview, bool frame, void *ctx, DriverReply reply) {
    WKWebView *view = (__bridge WKWebView *)webview;
    [view takeSnapshotWithConfiguration:nil completionHandler:^(NSImage *image, NSError *error) {
        if (!image || error) {
            reply(ctx, NULL, 0, (error.localizedDescription ?: @"窗口快照失败").UTF8String, false);
            return;
        }
        bool buttons = frame && addWindowButtons(image, view);
        // 只在主线程取图。连续截 Retina 大图时，TIFF 往返和 PNG 编码会挡住窗口重绘。
        CGImageRef pixels = CGImageRetain([image CGImageForProposedRect:NULL context:nil hints:nil]);
        if (!pixels) {
            reply(ctx, NULL, 0, "读取快照失败", false);
            return;
        }
        dispatch_async(dispatch_get_global_queue(QOS_CLASS_UTILITY, 0), ^{
            @autoreleasepool {
                NSBitmapImageRep *bitmap = [[NSBitmapImageRep alloc] initWithCGImage:pixels];
                CGImageRelease(pixels);
                NSData *data = [bitmap representationUsingType:NSBitmapImageFileTypePNG properties:@{}];
                if (!data.length) reply(ctx, NULL, 0, "PNG 编码失败", false);
                else reply(ctx, data.bytes, data.length, NULL, buttons);
            }
        });
    }];
}

bool confirm_install(const char *message, bool git, int testReply) {
    @autoreleasepool {
        NSAlert *alert = [NSAlert new];
        alert.messageText = git ? W(@"安装 Git？") : W(@"安装本地工具？");
        alert.informativeText = [NSString stringWithUTF8String:message];
        [alert addButtonWithTitle:git ? W(@"打开系统安装器") : W(@"安装")];
        [alert addButtonWithTitle:W(@"取消")];
#ifdef CUTABLE_SETUP_TEST
        if (testReply) {
            NSTimer *timer = [NSTimer timerWithTimeInterval:0.25 repeats:NO block:^(NSTimer *t) {
                if (NSApp.modalWindow == alert.window) [alert.buttons[testReply-1] performClick:nil];
            }];
            [NSRunLoop.mainRunLoop addTimer:timer forMode:NSModalPanelRunLoopMode];
        }
#endif
        return [alert runModal] == NSAlertFirstButtonReturn;
    }
}
