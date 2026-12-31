// 认不出的文件夹，看一眼里面有什么：多长、哪天拍的、抽一张画面、有人说话还是音乐。
// 只用系统自带的，不联网。原文件只读。看不了的回 false，由 ffmpeg 再试。
#import <AVFoundation/AVFoundation.h>
#import <Cocoa/Cocoa.h>
#import <ImageIO/ImageIO.h>
#import <SoundAnalysis/SoundAnalysis.h>

static NSURL *fileURL(const char *path) {
    return [NSURL fileURLWithFileSystemRepresentation:path isDirectory:NO relativeToURL:nil];
}
static bool saveJPEG(CGImageRef image, NSString *file) {
    NSURL *url = [NSURL fileURLWithPath:file];
    CGImageDestinationRef out = CGImageDestinationCreateWithURL((__bridge CFURLRef)url, CFSTR("public.jpeg"), 1, NULL);
    if (!out) return false;
    CGImageDestinationAddImage(out, image, (__bridge CFDictionaryRef)@{(id)kCGImageDestinationLossyCompressionQuality: @.72});
    bool ok = CGImageDestinationFinalize(out);
    CFRelease(out);
    return ok;
}
// 视频里写着的别的文件一概不去读。
static AVURLAsset *openClip(const char *path) {
    return [AVURLAsset URLAssetWithURL:fileURL(path)
                               options:@{AVURLAssetReferenceRestrictionsKey: @(AVAssetReferenceRestrictionForbidAll)}];
}
static bool loaded(AVURLAsset *clip, NSArray *keys) {
    dispatch_semaphore_t done = dispatch_semaphore_create(0);
    [clip loadValuesAsynchronouslyForKeys:keys completionHandler:^{ dispatch_semaphore_signal(done); }];
    if (dispatch_semaphore_wait(done, dispatch_time(DISPATCH_TIME_NOW, 15 * NSEC_PER_SEC))) {
        [clip cancelLoading];
        return false;
    }
    return true;
}
// shot 是拍摄的时刻，文件里没写就是 0。
bool peek_clip(const char *path, bool picture, double *secs, double *shot) {
    @autoreleasepool {
        AVURLAsset *clip = openClip(path);
        if (!loaded(clip, @[@"duration", @"tracks", @"creationDate"])) return false;
        if (![clip tracksWithMediaType:picture ? AVMediaTypeVideo : AVMediaTypeAudio].count) return false;
        double length = CMTimeGetSeconds(clip.duration);
        *secs = isfinite(length) && length > 0 ? length : 0;
        *shot = clip.creationDate.dateValue.timeIntervalSince1970;
        return true;
    }
}
bool peek_frame(const char *path, double at, int width, const char *to) {
    @autoreleasepool {
        AVURLAsset *clip = openClip(path);
        if (!loaded(clip, @[@"duration", @"tracks"])) return false;
        AVAssetImageGenerator *maker = [AVAssetImageGenerator assetImageGeneratorWithAsset:clip];
        maker.appliesPreferredTrackTransform = YES;
        maker.maximumSize = CGSizeMake(width, width);
        maker.requestedTimeToleranceBefore = maker.requestedTimeToleranceAfter = CMTimeMakeWithSeconds(1, 600);
        NSString *file = [NSString stringWithUTF8String:to];
        NSArray *times = @[[NSValue valueWithCMTime:CMTimeMakeWithSeconds(at, 600)]];
        dispatch_semaphore_t done = dispatch_semaphore_create(0);
        __block bool over = false, good = false;
        [maker generateCGImagesAsynchronouslyForTimes:times completionHandler:^(CMTime want, CGImageRef image, CMTime got, AVAssetImageGeneratorResult result, NSError *error) {
            @synchronized (times) {
                if (image && !over) good = saveJPEG(image, file);
                dispatch_semaphore_signal(done);
            }
        }];
        if (dispatch_semaphore_wait(done, dispatch_time(DISPATCH_TIME_NOW, 20 * NSEC_PER_SEC))) [maker cancelAllCGImageGeneration];
        @synchronized (times) {
            over = true;
            return good;
        }
    }
}
bool peek_image(const char *path, int width, const char *to) {
    @autoreleasepool {
        CGImageSourceRef source = CGImageSourceCreateWithURL((__bridge CFURLRef)fileURL(path), NULL);
        if (!source) return false;
        NSDictionary *small = @{(id)kCGImageSourceCreateThumbnailFromImageAlways: @YES, (id)kCGImageSourceCreateThumbnailWithTransform: @YES,
                                (id)kCGImageSourceThumbnailMaxPixelSize: @(width), (id)kCGImageSourceShouldCache: @NO};
        CGImageRef image = CGImageSourceCreateThumbnailAtIndex(source, 0, (__bridge CFDictionaryRef)small);
        CFRelease(source);
        if (!image) return false;
        // 透明的地方铺白，不然存成 JPEG 是黑的。
        size_t w = CGImageGetWidth(image), h = CGImageGetHeight(image);
        CGColorSpaceRef space = CGColorSpaceCreateWithName(kCGColorSpaceSRGB);
        CGContextRef c = CGBitmapContextCreate(NULL, w, h, 8, 0, space, (CGBitmapInfo)kCGImageAlphaNoneSkipLast);
        CGColorSpaceRelease(space);
        bool ok = false;
        if (c) {
            CGContextSetRGBFillColor(c, 1, 1, 1, 1);
            CGContextFillRect(c, CGRectMake(0, 0, w, h));
            CGContextDrawImage(c, CGRectMake(0, 0, w, h), image);
            CGImageRef flat = CGBitmapContextCreateImage(c);
            ok = flat && saveJPEG(flat, [NSString stringWithUTF8String:to]);
            CGImageRelease(flat);
            CGContextRelease(c);
        }
        CGImageRelease(image);
        return ok;
    }
}

@interface CuTableEar : NSObject <SNResultsObserving>
@property double speech, music, count;
@end
@implementation CuTableEar
- (void)request:(id<SNRequest>)request didProduceResult:(id<SNResult>)result {
    SNClassificationResult *heard = (id)result;
    self.speech += [heard classificationForIdentifier:@"speech"].confidence;
    self.music += [heard classificationForIdentifier:@"music"].confidence;
    self.count++;
}
@end
// 听三小段，每段 6 秒。只分得出说话还是音乐，听不出说了什么。
bool peek_sound(const char *path, double *speech, double *music) {
    @autoreleasepool {
        @try {
            AVAudioFile *file = [[AVAudioFile alloc] initForReading:fileURL(path) error:nil];
            if (!file || file.length <= 0) return false;
            AVAudioFormat *format = file.processingFormat;
            SNClassifySoundRequest *request = [[SNClassifySoundRequest alloc] initWithClassifierIdentifier:SNClassifierIdentifierVersion1 error:nil];
            SNAudioStreamAnalyzer *analyzer = [[SNAudioStreamAnalyzer alloc] initWithFormat:format];
            CuTableEar *ear = [CuTableEar new];
            if (!request || ![analyzer addRequest:request withObserver:ear error:nil]) return false;
            AVAudioFramePosition part = (AVAudioFramePosition)(format.sampleRate * 6), at = 0;
            bool brief = file.length <= part * 3;
            for (int i = 0; i < (brief ? 1 : 3); i++) {
                file.framePosition = brief ? 0 : (AVAudioFramePosition)(file.length * (.1 + .3 * i));
                AVAudioFrameCount want = (AVAudioFrameCount)(brief ? file.length : part);
                AVAudioPCMBuffer *buffer = [[AVAudioPCMBuffer alloc] initWithPCMFormat:format frameCapacity:want];
                if (!buffer || ![file readIntoBuffer:buffer frameCount:want error:nil] || !buffer.frameLength) break;
                [analyzer analyzeAudioBuffer:buffer atAudioFramePosition:at];
                at += buffer.frameLength;
            }
            [analyzer completeAnalysis];
            if (!ear.count) return false;
            *speech = ear.speech / ear.count;
            *music = ear.music / ear.count;
            return true;
        } @catch (NSException *error) {
            return false;
        }
    }
}
