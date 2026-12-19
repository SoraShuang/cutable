// 下载在后台线程等待，网络回调只接触独占打开的暂存文件描述符。
// 不把签名重定向 URL、Cookie 或下载内容写入日志。
#import <Foundation/Foundation.h>
#include <unistd.h>

@interface CuDownload : NSObject <NSURLSessionDataDelegate>
@property(nonatomic) int fd;
@property(nonatomic) int result;
@property(nonatomic) int64_t limit;
@property(atomic) int64_t received;
@property(nonatomic,strong) dispatch_semaphore_t finished;
@end

@implementation CuDownload
- (void)URLSession:(NSURLSession *)session task:(NSURLSessionTask *)task
 willPerformHTTPRedirection:(NSHTTPURLResponse *)response newRequest:(NSURLRequest *)request
 completionHandler:(void (^)(NSURLRequest *))complete {
    NSURL *u = request.URL;
    BOOL ok = [response.URL.host isEqual:@"v2.video"] && [u.scheme isEqual:@"https"]
        && !u.user && !u.password && (!u.port || u.port.intValue == 443)
        && [u.host isEqual:@"9b85c0350900fc727a1c73c8edc03f26.r2.cloudflarestorage.com"]
        && [u.path isEqual:[@"/v2-video/cli/" stringByAppendingString:
            [task.originalRequest.URL.path substringFromIndex:[@"/releases/" length]]]];
    if (!ok) self.result = 403;
    complete(ok ? request : nil);
}
- (void)URLSession:(NSURLSession *)session dataTask:(NSURLSessionDataTask *)task
 didReceiveResponse:(NSHTTPURLResponse *)response
 completionHandler:(void (^)(NSURLSessionResponseDisposition))complete {
    if (!self.result && response.statusCode != 200) self.result = (int)response.statusCode;
    if (response.expectedContentLength > self.limit) self.result = 422;
    complete(self.result ? NSURLSessionResponseCancel : NSURLSessionResponseAllow);
}
- (void)URLSession:(NSURLSession *)session dataTask:(NSURLSessionDataTask *)task
 didReceiveData:(NSData *)data {
    if (self.result) return;
    if (data.length > self.limit - self.received) {
        self.result = 422;
        [task cancel];
        return;
    }
    size_t pos = 0;
    while (pos < data.length) {
        ssize_t n = write(self.fd, (const char *)data.bytes + pos, data.length - pos);
        if (n < 0 && errno == EINTR) continue;
        if (n <= 0) {
            self.result = errno == ENOSPC ? 507 : 451;
            [task cancel];
            return;
        }
        pos += n;
    }
    self.received += data.length;
}
- (void)URLSession:(NSURLSession *)session task:(NSURLSessionTask *)task didCompleteWithError:(NSError *)error {
    if (!self.result && error) self.result = (int)error.code;
    dispatch_semaphore_signal(self.finished);
}
@end

int download_tool(const char *url, int fd, int64_t limit, bool (*tick)(void *,int64_t), void *ctx) {
    @autoreleasepool {
        CuDownload *delegate = [CuDownload new];
        delegate.fd = fd;
        delegate.limit = limit;
        delegate.finished = dispatch_semaphore_create(0);
        NSURLSessionConfiguration *c = [NSURLSessionConfiguration ephemeralSessionConfiguration];
        c.URLCache = nil;
        c.HTTPCookieStorage = nil;
        c.URLCredentialStorage = nil;
        c.timeoutIntervalForRequest = 25;
        c.timeoutIntervalForResource = 600;
        NSURLSession *s = [NSURLSession sessionWithConfiguration:c delegate:delegate delegateQueue:nil];
        NSURLSessionDataTask *t = [s dataTaskWithURL:[NSURL URLWithString:[NSString stringWithUTF8String:url]]];
        [t resume];
        while (dispatch_semaphore_wait(delegate.finished, dispatch_time(DISPATCH_TIME_NOW, 80*NSEC_PER_MSEC))) {
            if (!tick(ctx,delegate.received)) [t cancel];
        }
        [s finishTasksAndInvalidate];
        return delegate.result;
    }
}
