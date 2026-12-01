//! タイピング音を、WebKit の Web Audio を通さずに、アプリの本体から鳴らす（ADR-008）。
//!
//! 画面（Web UI）は、設定がオンになったとき、選んでいる音色の素材（WAV のバイト列）を 1 度だけ渡し（`typing_sound_load`）、
//! 鳴らすキーのたびに、種類と音量と音色だけを頼む（`typing_sound_key`。結果は待たない）。ここは専用のスレッドで、
//! 間引き、素材の選び方、高さと大きさの揺れ、頭の無音を飛ばす位置を決め、出力に混ぜる。決めるのはこちらだけで、
//! 画面の側（Web Audio の控え）は、ネイティブが使えないときだけ、自分の同じ規則で鳴らす（数値は src/features/typing-sound/
//! nativeParity.test.ts が、この定数と一致することを見る）。
//!
//! - 出力は、最初に鳴らすときに開く。設定がオフになったら閉じて、素材を捨てる。
//! - 出力の機器の確認は、鳴らす処理（キーごとの処理とオーディオのコールバック）の中に入れない。既定の出力機器の変化と、出力のエラーは、
//!   cpal が別のスレッドから知らせる（macOS は、既定の出力機器の変更を OS の通知で受ける）。ここは旗を立てるだけで、次のキーの前に
//!   出力を閉じて、そのキーで開き直す。
//! - 出力を開けなかったとき、または内部の失敗のあと、`typing_sound_key` は失敗を返す。画面は Web Audio に切り替える。
//! - ログ（ADR-007）と計測は、ログが有効の間だけ。機器の名前は、どこにも書かない（cpal の誤りの種類の名前だけを書く）。
//!
//! 出力の機器は `OutputBackend` で差し替えられる。単体テストは、メモリに書き出す偽物で、機器を開かずに確かめる。

use crate::error::{CommandError, ErrorKind};
use crate::logging::LogState;
use serde_json::{Map, Value};
use std::any::Any;
use std::collections::HashMap;
use std::io::Cursor;
use std::sync::atomic::{AtomicBool, AtomicU32, AtomicU64, AtomicUsize, Ordering};
use std::sync::mpsc::{self, Receiver, RecvTimeoutError, Sender, SyncSender, TryRecvError};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

// ---- 鳴らし方の数値。src/features/typing-sound/player.ts と onset.ts の値と同じ（nativeParity.test.ts が見る） ----

/// 音を鳴らす間隔の下限（ミリ秒）。これより詰まる分は間引く。
pub const MIN_INTERVAL_MS: u64 = 30;
/// 同時に鳴る音の上限。
pub const MAX_VOICES: usize = 8;
/// Enter の再生速度（1 が元の高さ）。
pub const ENTER_RATE: f64 = 0.8;
/// 高さ（再生速度）の揺れの幅（±4%）。
pub const PITCH_JITTER: f64 = 0.04;
/// 音量の揺れの幅（±10%）。
pub const GAIN_JITTER: f64 = 0.1;
/// 音量の段階の gain。
pub const VOLUME_GAIN_LOW: f64 = 0.25;
pub const VOLUME_GAIN_MEDIUM: f64 = 0.5;
pub const VOLUME_GAIN_HIGH: f64 = 1.0;
/// 音色の gain。
pub const TIMBRE_GAIN_KEYBOARD: f64 = 1.0;
pub const TIMBRE_GAIN_TYPEWRITER: f64 = 1.15;
/// 最大値のこの割合を最初に超えた点を、音の立ち上がりとみなす。
pub const ONSET_THRESHOLD_RATIO: f64 = 0.1;
/// 立ち上がりより、この秒数だけ前から鳴らす。
pub const ONSET_LEAD_SECONDS: f64 = 0.002;

/// 計測のまとめを書く間隔。
pub const SUMMARY_INTERVAL: Duration = Duration::from_secs(60);
/// 同じ出来事のログを書く回数の上限（この間隔あたり）。出力のエラーが続いても、ログを埋めない。
const LOG_LIMIT_PER_WINDOW: u32 = 10;
const LOG_LIMIT_WINDOW: Duration = Duration::from_secs(60);
/// 1 度に受け取る素材の数と大きさの上限（base64 の文字数）。
const MAX_SOUNDS_PER_LOAD: usize = 32;
const MAX_SOUND_BASE64_CHARS: usize = 4 * 1024 * 1024;
/// 出力を開いてからこの間に届いた「既定の出力機器が替わった」は、閉じて開き直す理由にしない（開いた直後の通知で、開き直しを繰り返さないため。
/// macOS の cpal は、既定の出力機器の変更を自分で追って出力を付け替えるので、この間の変更も、音は新しい機器で鳴る）。
const DEVICE_CHANGE_SETTLE: Duration = Duration::from_secs(1);
/// 出力を開いてから、最初のコールバック（バッファの大きさが分かる）を待つ上限。これを過ぎても来なければ、バッファの大きさは分からないものとして記録する。
const FIRST_CALLBACK_WAIT: Duration = Duration::from_secs(2);

// ---- 種類 ----

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum Timbre {
    Keyboard,
    Typewriter,
}

impl Timbre {
    pub fn parse(raw: &str) -> Option<Timbre> {
        match raw {
            "keyboard" => Some(Timbre::Keyboard),
            "typewriter" => Some(Timbre::Typewriter),
            _ => None,
        }
    }

    pub fn as_str(self) -> &'static str {
        match self {
            Timbre::Keyboard => "keyboard",
            Timbre::Typewriter => "typewriter",
        }
    }

    fn gain(self) -> f64 {
        match self {
            Timbre::Keyboard => TIMBRE_GAIN_KEYBOARD,
            Timbre::Typewriter => TIMBRE_GAIN_TYPEWRITER,
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Volume {
    Low,
    Medium,
    High,
}

impl Volume {
    pub fn parse(raw: &str) -> Option<Volume> {
        match raw {
            "low" => Some(Volume::Low),
            "medium" => Some(Volume::Medium),
            "high" => Some(Volume::High),
            _ => None,
        }
    }

    fn gain(self) -> f64 {
        match self {
            Volume::Low => VOLUME_GAIN_LOW,
            Volume::Medium => VOLUME_GAIN_MEDIUM,
            Volume::High => VOLUME_GAIN_HIGH,
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Kind {
    Key,
    Enter,
}

impl Kind {
    pub fn parse(raw: &str) -> Option<Kind> {
        match raw {
            "key" => Some(Kind::Key),
            "enter" => Some(Kind::Enter),
            _ => None,
        }
    }
}

// ---- 素材 ----

/// 読み込んだ素材 1 つ。標本は、チャンネルを交互に並べた f32（-1 から 1）。
pub struct SoundData {
    channels: usize,
    sample_rate: u32,
    samples: Vec<f32>,
    /// 鳴り始めの位置（秒）。素材の頭の無音を飛ばす。
    offset_seconds: f64,
}

impl SoundData {
    /// 標本から作る（鳴り始めの位置も求める）。
    pub fn from_samples(samples: Vec<f32>, channels: usize, sample_rate: u32) -> SoundData {
        let channels = channels.max(1);
        let frames = samples.len() / channels;
        let per_channel: Vec<Vec<f32>> = (0..channels).map(|c| (0..frames).map(|f| samples[f * channels + c]).collect()).collect();
        let refs: Vec<&[f32]> = per_channel.iter().map(|c| c.as_slice()).collect();
        let duration = if sample_rate > 0 { frames as f64 / f64::from(sample_rate) } else { 0.0 };
        let offset_seconds = onset_offset_seconds(&refs, f64::from(sample_rate)).min(duration.max(0.0));
        SoundData { channels, sample_rate, samples, offset_seconds }
    }

    /// WAV のバイト列を読む（rodio の wav。標本は i16 などから f32 にする）。
    pub fn from_wav(bytes: Vec<u8>) -> Result<SoundData, String> {
        use rodio::Source;
        let decoder = rodio::Decoder::new(Cursor::new(bytes)).map_err(|e| format!("decode: {e}"))?;
        let channels = usize::from(decoder.channels().get());
        let sample_rate = decoder.sample_rate().get();
        let samples: Vec<f32> = decoder.collect();
        if samples.len() < channels {
            return Err("decode: empty".to_string());
        }
        Ok(SoundData::from_samples(samples, channels, sample_rate))
    }

    pub fn frames(&self) -> usize {
        self.samples.len() / self.channels
    }

    #[cfg(test)]
    pub fn offset_seconds(&self) -> f64 {
        self.offset_seconds
    }
}

/// 鳴り始めの位置（秒、0 以上）。src/features/typing-sound/onset.ts の onsetOffsetSeconds と同じ求め方:
/// 振幅は、どのチャンネルでも、その点で最も大きい絶対値で見る。最大値は全チャンネルを通した最大の絶対値。最初に最大値の 10% を超える点の 2 ms 前。
/// 無音だけ、標本がない、標本化周波数が正の有限の数でないときは 0。数でない標本（NaN）は無視する。
pub fn onset_offset_seconds(channels: &[&[f32]], sample_rate: f64) -> f64 {
    if !(sample_rate.is_finite() && sample_rate > 0.0) {
        return 0.0;
    }
    let mut peak = 0.0f64;
    let mut frames = 0usize;
    for channel in channels {
        frames = frames.max(channel.len());
        for &v in channel.iter() {
            let a = f64::from(v).abs();
            if a > peak {
                peak = a;
            }
        }
    }
    if !(peak > 0.0) || !peak.is_finite() {
        return 0.0;
    }
    let threshold = peak * ONSET_THRESHOLD_RATIO;
    for i in 0..frames {
        for channel in channels {
            if i < channel.len() && f64::from(channel[i]).abs() > threshold {
                return (i as f64 / sample_rate - ONSET_LEAD_SECONDS).max(0.0);
            }
        }
    }
    0.0
}

// ---- 計測（ログが有効の間だけ。分布は src/logging/perf.ts と同じ固定のバケツ） ----

const BUCKETS: usize = 141;
const BUCKET_BASE_MS: f64 = 0.1;
const BUCKET_RATIO: f64 = 1.1;

fn bucket_index(ms: f64) -> usize {
    if ms <= BUCKET_BASE_MS {
        return 0;
    }
    ((ms / BUCKET_BASE_MS).ln() / BUCKET_RATIO.ln()).ceil().clamp(0.0, (BUCKETS - 1) as f64) as usize
}

fn bucket_upper(index: usize) -> f64 {
    BUCKET_BASE_MS * BUCKET_RATIO.powi(index as i32)
}

fn round1(x: f64) -> f64 {
    (x * 10.0).round() / 10.0
}

/// 区間 1 つの分布。記録は、割り込みのない原子操作だけ（オーディオのコールバックから呼べる）。
pub struct Hist {
    total_us: AtomicU64,
    max_us: AtomicU64,
    buckets: [AtomicU32; BUCKETS],
}

#[derive(Debug, PartialEq)]
pub struct Summary {
    pub count: u64,
    pub p50_ms: f64,
    pub p95_ms: f64,
    pub max_ms: f64,
    pub total_ms: f64,
}

impl Default for Hist {
    fn default() -> Self {
        Hist { total_us: AtomicU64::new(0), max_us: AtomicU64::new(0), buckets: std::array::from_fn(|_| AtomicU32::new(0)) }
    }
}

impl Hist {
    pub fn record(&self, ms: f64) {
        if !ms.is_finite() || ms < 0.0 {
            return;
        }
        let us = (ms * 1000.0).round() as u64;
        self.total_us.fetch_add(us, Ordering::Relaxed);
        self.max_us.fetch_max(us, Ordering::Relaxed);
        self.buckets[bucket_index(ms)].fetch_add(1, Ordering::Relaxed);
    }

    /// たまった分を取り出して空にする。1 件もなければ None。p50 と p95 は、バケツの上端（最大を超えない）。
    pub fn drain(&self) -> Option<Summary> {
        let counts: Vec<u64> = self.buckets.iter().map(|b| u64::from(b.swap(0, Ordering::Relaxed))).collect();
        let total_us = self.total_us.swap(0, Ordering::Relaxed);
        let max_us = self.max_us.swap(0, Ordering::Relaxed);
        let count: u64 = counts.iter().sum();
        if count == 0 {
            return None;
        }
        let max_ms = max_us as f64 / 1000.0;
        let percentile = |p: f64| {
            let target = ((p * count as f64).ceil() as u64).max(1);
            let mut seen = 0;
            for (i, c) in counts.iter().enumerate() {
                seen += c;
                if seen >= target {
                    return bucket_upper(i).min(max_ms);
                }
            }
            max_ms
        };
        Some(Summary { count, p50_ms: round1(percentile(0.5)), p95_ms: round1(percentile(0.95)), max_ms: round1(max_ms), total_ms: round1(total_us as f64 / 1000.0) })
    }
}

/// 計測の入れ物。`enabled` はログが有効の間だけ true（エンジンが更新する）。無効の間は、何も数えない。
#[derive(Default)]
pub struct Stats {
    enabled: AtomicBool,
    /// 画面が頼んでから、本体が受け取るまで（一方向。画面の時刻と本体の時刻は同じマシンの壁の時計）。
    pub handoff: Hist,
    /// 本体が受け取ってから、出力のコールバックが音を混ぜ始めるまで。
    pub mix_start: Hist,
    /// OS が知らせる、コールバックから再生までの遅れ（音が鳴っているコールバックだけ）。
    pub os_latency: Hist,
}

impl Stats {
    pub fn set_enabled(&self, enabled: bool) {
        self.enabled.store(enabled, Ordering::Relaxed);
    }

    pub fn enabled(&self) -> bool {
        self.enabled.load(Ordering::Relaxed)
    }

    fn record_handoff(&self, ms: f64) {
        if self.enabled() {
            self.handoff.record(ms);
        }
    }

    fn record_mix_start(&self, ms: f64) {
        if self.enabled() {
            self.mix_start.record(ms);
        }
        #[cfg(feature = "isolation-probe")]
        crate::probe::record_handoff_sample("mix-start", ms);
    }

    fn record_os_latency(&self, ms: f64) {
        if self.enabled() {
            self.os_latency.record(ms);
        }
    }
}

// ---- 混ぜる側（オーディオのコールバックで動く。確保、鍵の待ち、機器の確認、ログの書き込みをしない） ----

struct Voice {
    sound: Arc<SoundData>,
    /// 素材の中の位置（フレーム。小数）。
    pos: f64,
    /// 1 フレームの出力で進む素材のフレーム数（再生速度 × 素材の標本化周波数 / 出力の標本化周波数）。
    step: f64,
    gain: f32,
    received: Instant,
    started: bool,
    active: Arc<AtomicUsize>,
}

impl Drop for Voice {
    fn drop(&mut self) {
        self.active.fetch_sub(1, Ordering::SeqCst);
    }
}

impl Voice {
    /// out（チャンネルを交互に並べた出力）に足す。終わったら true。素材が 1 チャンネルなら、全チャンネルに同じ音を出す。
    fn mix_into(&mut self, out: &mut [f32], channels: usize) -> bool {
        let src_frames = self.sound.frames();
        let src_channels = self.sound.channels;
        for frame in out.chunks_mut(channels) {
            let index = self.pos as usize;
            if index >= src_frames {
                return true;
            }
            let frac = (self.pos - index as f64) as f32;
            for (c, slot) in frame.iter_mut().enumerate() {
                let sc = c.min(src_channels - 1);
                let a = self.sound.samples[index * src_channels + sc];
                let b = if index + 1 < src_frames { self.sound.samples[(index + 1) * src_channels + sc] } else { 0.0 };
                *slot += (a + (b - a) * frac) * self.gain;
            }
            self.pos += self.step;
        }
        self.pos as usize >= src_frames
    }
}

/// 出力のコールバックから呼ぶ混ぜ器。新しい音は、チャンネル（try_recv。待たない）で受け取る。
pub struct Mixer {
    rx: Receiver<Voice>,
    voices: Vec<Voice>,
    stats: Arc<Stats>,
}

impl Mixer {
    fn new(rx: Receiver<Voice>, stats: Arc<Stats>) -> Mixer {
        Mixer { rx, voices: Vec::with_capacity(MAX_VOICES * 4), stats }
    }

    /// out を 1 回分埋める。os_latency は、OS が知らせる、このコールバックから再生までの遅れ（取れるとき）。
    pub fn render(&mut self, out: &mut [f32], channels: usize, os_latency: Option<Duration>) {
        out.fill(0.0);
        if channels == 0 {
            return;
        }
        loop {
            match self.rx.try_recv() {
                Ok(voice) => self.voices.push(voice),
                Err(TryRecvError::Empty | TryRecvError::Disconnected) => break,
            }
        }
        if self.voices.is_empty() {
            return;
        }
        if let Some(latency) = os_latency {
            self.stats.record_os_latency(latency.as_secs_f64() * 1000.0);
        }
        let stats = &self.stats;
        let now = Instant::now();
        self.voices.retain_mut(|voice| {
            if !voice.started {
                voice.started = true;
                stats.record_mix_start(now.saturating_duration_since(voice.received).as_secs_f64() * 1000.0);
            }
            !voice.mix_into(out, channels)
        });
        for v in out.iter_mut() {
            *v = v.clamp(-1.0, 1.0);
        }
    }
}

// ---- 出力の機器 ----

/// 出力の流れが知らせること（cpal のエラーのコールバックなど、別のスレッドから立てる旗）。
#[derive(Default)]
pub struct Signals {
    /// 出力が使えなくなった（機器が外れた、など）。次のキーで閉じて開き直す。
    broken: AtomicBool,
    /// 既定の出力機器が替わった。次のキーで閉じて、新しい機器で開き直す。
    device_changed: AtomicBool,
    error_label: Mutex<&'static str>,
}

impl Signals {
    #[cfg_attr(feature = "isolation-probe", allow(dead_code))]
    pub fn report_error(&self, label: &'static str) {
        *self.error_label.lock().unwrap_or_else(|e| e.into_inner()) = label;
        self.broken.store(true, Ordering::SeqCst);
    }

    #[cfg_attr(feature = "isolation-probe", allow(dead_code))]
    pub fn report_device_changed(&self) {
        self.device_changed.store(true, Ordering::SeqCst);
    }

    fn label(&self) -> &'static str {
        *self.error_label.lock().unwrap_or_else(|e| e.into_inner())
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct OutputInfo {
    pub sample_rate: u32,
    pub channels: usize,
}

/// 開いた出力。guard を捨てると、出力が閉じる。first_callback_frames は、最初のコールバックのフレーム数（バッファの大きさ。まだなら 0）。
pub struct OpenedOutput {
    pub info: OutputInfo,
    pub guard: Box<dyn Any>,
    pub first_callback_frames: Arc<AtomicU32>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct OpenError {
    /// 誤りの種類の名前（機器の名前やメッセージは入れない）。
    pub label: &'static str,
}

pub trait OutputBackend: 'static {
    fn open(&mut self, mixer: Mixer, signals: Arc<Signals>) -> Result<OpenedOutput, OpenError>;
}

/// 実機の出力（cpal）。既定の出力機器を、f32 の既定の設定で開く。バッファの大きさは機器の既定のまま（機器全体の設定は変えない）。
/// 隔離の検証用のビルド（feature isolation-probe）は、機器を開かない出力（SilentBackend）を使うので、こちらは使わない。
#[cfg_attr(feature = "isolation-probe", allow(dead_code))]
pub struct CpalBackend;

#[cfg_attr(feature = "isolation-probe", allow(dead_code))]
fn cpal_label(kind: cpal::ErrorKind) -> &'static str {
    match kind {
        cpal::ErrorKind::DeviceBusy => "DeviceBusy",
        cpal::ErrorKind::DeviceChanged => "DeviceChanged",
        cpal::ErrorKind::DeviceNotAvailable => "DeviceNotAvailable",
        cpal::ErrorKind::HostUnavailable => "HostUnavailable",
        cpal::ErrorKind::InvalidInput => "InvalidInput",
        cpal::ErrorKind::PermissionDenied => "PermissionDenied",
        cpal::ErrorKind::RealtimeDenied => "RealtimeDenied",
        cpal::ErrorKind::ResourceExhausted => "ResourceExhausted",
        cpal::ErrorKind::StreamInvalidated => "StreamInvalidated",
        cpal::ErrorKind::UnsupportedConfig => "UnsupportedConfig",
        _ => "Other",
    }
}

#[cfg_attr(feature = "isolation-probe", allow(dead_code))]
fn open_error(e: cpal::Error) -> OpenError {
    OpenError { label: cpal_label(e.kind()) }
}

impl OutputBackend for CpalBackend {
    fn open(&mut self, mixer: Mixer, signals: Arc<Signals>) -> Result<OpenedOutput, OpenError> {
        use cpal::traits::{DeviceTrait, HostTrait, StreamTrait};
        let device = cpal::default_host().default_output_device().ok_or(OpenError { label: "NoDevice" })?;
        let default = device.default_output_config().map_err(open_error)?;
        let supported = if default.sample_format() == cpal::SampleFormat::F32 {
            default
        } else {
            let wanted = default.sample_rate();
            device
                .supported_output_configs()
                .map_err(open_error)?
                .find(|c| c.sample_format() == cpal::SampleFormat::F32)
                .map(|c| c.try_with_sample_rate(wanted).unwrap_or_else(|| c.with_max_sample_rate()))
                .ok_or(OpenError { label: "UnsupportedConfig" })?
        };
        let channels = usize::from(supported.channels());
        let sample_rate = supported.sample_rate();
        let first_callback_frames = Arc::new(AtomicU32::new(0));
        let frames_seen = first_callback_frames.clone();
        let error_signals = signals.clone();
        let mut mixer = mixer;
        let stream = device
            .build_output_stream::<f32, _, _>(
                supported.config(),
                move |data: &mut [f32], info: &cpal::OutputCallbackInfo| {
                    let stamp = info.timestamp();
                    let latency = stamp.playback.checked_duration_since(stamp.callback);
                    if frames_seen.load(Ordering::Relaxed) == 0 {
                        frames_seen.store((data.len() / channels.max(1)) as u32, Ordering::Relaxed);
                    }
                    mixer.render(data, channels, latency);
                },
                move |err: cpal::Error| match err.kind() {
                    cpal::ErrorKind::DeviceChanged => error_signals.report_device_changed(),
                    // 実時間の優先度が取れなかっただけで、音は出る。
                    cpal::ErrorKind::RealtimeDenied => {}
                    kind => error_signals.report_error(cpal_label(kind)),
                },
                None,
            )
            .map_err(open_error)?;
        stream.play().map_err(open_error)?;
        Ok(OpenedOutput { info: OutputInfo { sample_rate, channels }, guard: Box::new(stream), first_callback_frames })
    }
}

/// 隔離の検証用のビルド（feature isolation-probe）の出力。機器を開かず、10 ms ごとに混ぜ器を回して、結果は捨てる（音は出ない）。
#[cfg(feature = "isolation-probe")]
pub struct SilentBackend;

#[cfg(feature = "isolation-probe")]
struct SilentGuard {
    stop: Arc<AtomicBool>,
    thread: Option<std::thread::JoinHandle<()>>,
}

#[cfg(feature = "isolation-probe")]
impl Drop for SilentGuard {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::SeqCst);
        if let Some(t) = self.thread.take() {
            let _ = t.join();
        }
    }
}

#[cfg(feature = "isolation-probe")]
impl OutputBackend for SilentBackend {
    fn open(&mut self, mixer: Mixer, _signals: Arc<Signals>) -> Result<OpenedOutput, OpenError> {
        const RATE: u32 = 48_000;
        const FRAMES: usize = 480;
        let stop = Arc::new(AtomicBool::new(false));
        let first = Arc::new(AtomicU32::new(0));
        let (stop_flag, first_flag) = (stop.clone(), first.clone());
        let mut mixer = mixer;
        let thread = std::thread::Builder::new()
            .name("typing-sound-silent".into())
            .spawn(move || {
                let mut scratch = vec![0.0f32; FRAMES * 2];
                while !stop_flag.load(Ordering::SeqCst) {
                    first_flag.store(FRAMES as u32, Ordering::Relaxed);
                    mixer.render(&mut scratch, 2, None);
                    std::thread::sleep(Duration::from_millis(10));
                }
            })
            .map_err(|_| OpenError { label: "ResourceExhausted" })?;
        Ok(OpenedOutput { info: OutputInfo { sample_rate: RATE, channels: 2 }, guard: Box::new(SilentGuard { stop, thread: Some(thread) }), first_callback_frames: first })
    }
}

// ---- ログの受け口 ----

pub trait LogSink: Send + Sync {
    fn enabled(&self) -> bool;
    fn event(&self, level: &str, source: &str, event: &str, data: &Map<String, Value>);
}

impl LogSink for LogState {
    fn enabled(&self) -> bool {
        self.is_enabled()
    }

    fn event(&self, level: &str, source: &str, event: &str, data: &Map<String, Value>) {
        self.record(level, source, event, data);
    }
}

fn data(pairs: &[(&str, Value)]) -> Map<String, Value> {
    pairs.iter().map(|(k, v)| ((*k).to_string(), v.clone())).collect()
}

/// 同じ出来事を、LOG_LIMIT_WINDOW のあいだに LOG_LIMIT_PER_WINDOW 回までしか書かない。
#[derive(Default)]
struct LogLimiter {
    windows: HashMap<&'static str, (Instant, u32)>,
}

impl LogLimiter {
    fn allow(&mut self, event: &'static str, now: Instant) -> bool {
        let entry = self.windows.entry(event).or_insert((now, 0));
        if now.saturating_duration_since(entry.0) >= LOG_LIMIT_WINDOW {
            *entry = (now, 0);
        }
        if entry.1 >= LOG_LIMIT_PER_WINDOW {
            return false;
        }
        entry.1 += 1;
        true
    }
}

// ---- エンジン（専用のスレッドが持つ。単体テストは直接呼ぶ） ----

/// 画面からの、鳴らす要求 1 つ。
#[derive(Clone, Copy, Debug)]
pub struct KeyRequest {
    pub kind: Kind,
    pub volume: Volume,
    pub timbre: Timbre,
    /// 本体が受け取った時刻（間引きの基準にも使う）。
    pub received: Instant,
    /// 画面が頼んでから本体が受け取るまで（ミリ秒。画面が時刻を渡したとき）。
    pub handoff_ms: Option<f64>,
}

#[derive(Debug, Clone, PartialEq)]
pub enum KeyOutcome {
    Played { index: usize, rate: f64, gain: f64, offset_seconds: f64 },
    /// 間引いた（前の音から MIN_INTERVAL_MS 未満）。
    Throttled,
    /// その音色の素材がない（設定がオフ、読み込み前）。出力は開かない。
    NoAssets,
    /// 同時に鳴る音が MAX_VOICES 個。
    VoiceLimit,
    /// 出力を開けなかった。
    OpenFailed,
}

#[derive(Debug, PartialEq)]
pub struct LoadOutcome {
    pub ok: usize,
    pub failed: usize,
}

/// 画面が見る状態。出力を開けなかったとき、または内部の失敗のあと、true（`typing_sound_key` が失敗を返す）。
#[derive(Default)]
pub struct Health {
    failed: AtomicBool,
}

struct Output {
    info: OutputInfo,
    _guard: Box<dyn Any>,
    tx: Sender<Voice>,
    active: Arc<AtomicUsize>,
    signals: Arc<Signals>,
    first_callback_frames: Arc<AtomicU32>,
    reason: &'static str,
    announced: bool,
    opened_at: Instant,
}

pub struct Engine<B: OutputBackend> {
    backend: B,
    log: Arc<dyn LogSink>,
    stats: Arc<Stats>,
    health: Arc<Health>,
    rng: Box<dyn FnMut() -> f64 + Send>,
    assets: HashMap<Timbre, Vec<Arc<SoundData>>>,
    last_index: HashMap<Timbre, usize>,
    last_at: Option<Instant>,
    output: Option<Output>,
    ever_opened: bool,
    next_reason: &'static str,
    limiter: LogLimiter,
    last_summary: Instant,
    device_settle: Duration,
}

/// 直前と同じものを避けて選ぶ（player.ts の pickIndex と同じ）。最初は全部から、2 回目からは直前を除いた (count - 1) 個から。
fn pick_index(count: usize, last: Option<usize>, rng: &mut dyn FnMut() -> f64) -> usize {
    if count <= 1 {
        return 0;
    }
    match last.filter(|&l| l < count) {
        None => ((rng() * count as f64).floor() as usize).min(count - 1),
        Some(last) => {
            let index = ((rng() * (count - 1) as f64).floor() as usize).min(count - 2);
            if index >= last {
                index + 1
            } else {
                index
            }
        }
    }
}

impl<B: OutputBackend> Engine<B> {
    pub fn new(backend: B, log: Arc<dyn LogSink>, stats: Arc<Stats>, health: Arc<Health>, rng: Box<dyn FnMut() -> f64 + Send>, now: Instant) -> Engine<B> {
        Engine {
            backend,
            log,
            stats,
            health,
            rng,
            assets: HashMap::new(),
            last_index: HashMap::new(),
            last_at: None,
            output: None,
            ever_opened: false,
            next_reason: "first-key",
            limiter: LogLimiter::default(),
            last_summary: now,
            device_settle: DEVICE_CHANGE_SETTLE,
        }
    }

    /// 開いた直後の「機器が替わった」を無視する間（テストが縮める）。
    #[cfg(test)]
    fn with_device_settle(mut self, settle: Duration) -> Self {
        self.device_settle = settle;
        self
    }

    #[cfg(test)]
    pub fn is_open(&self) -> bool {
        self.output.is_some()
    }

    fn emit(&mut self, level: &str, event: &'static str, pairs: &[(&str, Value)]) {
        if !self.log.enabled() || !self.limiter.allow(event, Instant::now()) {
            return;
        }
        self.log.event(level, "typing-sound", event, &data(pairs));
    }

    /// 音色の素材（WAV のバイト列）を読み込んで、メモリに置く。出力は開かない。同じ音色を渡し直すと置き換える。
    /// 1 つも読めなければ Err（置かない）。
    pub fn load(&mut self, timbre: Timbre, files: Vec<Vec<u8>>) -> Result<LoadOutcome, String> {
        let mut sounds = Vec::new();
        let mut failed = 0;
        let mut first_error: Option<String> = None;
        for bytes in files {
            match SoundData::from_wav(bytes) {
                Ok(sound) => sounds.push(Arc::new(sound)),
                Err(e) => {
                    failed += 1;
                    first_error.get_or_insert(e);
                }
            }
        }
        let ok = sounds.len();
        let level = if failed > 0 { "warn" } else { "info" };
        self.emit(level, "native.load", &[("timbre", timbre.as_str().into()), ("ok", ok.into()), ("failed", failed.into())]);
        if ok == 0 {
            return Err(first_error.unwrap_or_else(|| "no sounds".to_string()));
        }
        self.assets.insert(timbre, sounds);
        self.last_index.remove(&timbre);
        Ok(LoadOutcome { ok, failed })
    }

    fn close(&mut self, reason: &'static str) {
        if self.output.take().is_some() {
            self.emit("info", "native.output-closed", &[("reason", reason.into())]);
        }
    }

    /// 旗を見る（鳴らす処理の中ではなく、キーを受け取った直後と、1 秒ごとの tick で呼ぶ）。機器を調べることはしない。
    fn consume_signals(&mut self) {
        let Some(output) = &self.output else { return };
        let broken = output.signals.broken.swap(false, Ordering::SeqCst);
        let changed = output.signals.device_changed.swap(false, Ordering::SeqCst);
        if broken {
            let label = output.signals.label();
            self.emit("warn", "native.output-error", &[("error", label.into())]);
            self.close("output-error");
            self.next_reason = "after-error";
        } else if changed {
            let settled = output.opened_at.elapsed() >= self.device_settle;
            self.emit("info", "native.device-changed", &[("reopen", settled.into())]);
            if settled {
                self.close("device-changed");
                self.next_reason = "after-device-change";
            }
        }
    }

    fn open_output(&mut self) -> Result<(), OpenError> {
        let (tx, rx) = mpsc::channel();
        let mixer = Mixer::new(rx, self.stats.clone());
        let signals = Arc::new(Signals::default());
        match self.backend.open(mixer, signals.clone()) {
            Ok(opened) => {
                let reason = if self.ever_opened { self.next_reason } else { "first-key" };
                self.ever_opened = true;
                self.output = Some(Output {
                    info: opened.info,
                    _guard: opened.guard,
                    tx,
                    active: Arc::new(AtomicUsize::new(0)),
                    signals,
                    first_callback_frames: opened.first_callback_frames,
                    reason,
                    announced: false,
                    opened_at: Instant::now(),
                });
                self.health.failed.store(false, Ordering::SeqCst);
                Ok(())
            }
            Err(e) => {
                self.emit("warn", "native.open-failed", &[("error", e.label.into())]);
                self.health.failed.store(true, Ordering::SeqCst);
                Err(e)
            }
        }
    }

    /// 出力を開いたことを書く。最初のコールバックが来ていれば、バッファの大きさも添える。来るまでは待たない（キーの処理を止めない。
    /// 次のキーか 1 秒ごとの tick で、もう一度見る）。FIRST_CALLBACK_WAIT を過ぎても来なければ、バッファの大きさは null で書く。
    fn announce_open(&mut self) {
        let Some(output) = &self.output else { return };
        if output.announced {
            return;
        }
        let frames = output.first_callback_frames.load(Ordering::Relaxed);
        if frames == 0 && output.opened_at.elapsed() < FIRST_CALLBACK_WAIT {
            return;
        }
        let info = output.info;
        let reason = output.reason;
        let buffer_frames: Value = if frames > 0 { frames.into() } else { Value::Null };
        if let Some(o) = &mut self.output {
            o.announced = true;
        }
        self.emit(
            "info",
            "native.output-opened",
            &[("sample_rate", info.sample_rate.into()), ("channels", info.channels.into()), ("buffer_frames", buffer_frames), ("reason", reason.into())],
        );
    }

    /// 本文の keydown 1 つ分。間引き、素材の選び方、揺れを決めて、出力に音を渡す。
    pub fn key(&mut self, req: KeyRequest) -> KeyOutcome {
        self.stats.set_enabled(self.log.enabled());
        if let Some(ms) = req.handoff_ms {
            self.stats.record_handoff(ms);
            #[cfg(feature = "isolation-probe")]
            crate::probe::record_handoff_sample("handoff", ms);
        }
        if let Some(last) = self.last_at {
            if req.received.saturating_duration_since(last) < Duration::from_millis(MIN_INTERVAL_MS) {
                return KeyOutcome::Throttled;
            }
        }
        let count = self.assets.get(&req.timbre).map_or(0, Vec::len);
        if count == 0 {
            return KeyOutcome::NoAssets;
        }
        self.consume_signals();
        if self.output.is_none() && self.open_output().is_err() {
            return KeyOutcome::OpenFailed;
        }
        let Some(output) = &self.output else { return KeyOutcome::OpenFailed };
        if output.active.load(Ordering::SeqCst) >= MAX_VOICES {
            return KeyOutcome::VoiceLimit;
        }
        let index = pick_index(count, self.last_index.get(&req.timbre).copied(), &mut *self.rng);
        let sound = self.assets[&req.timbre][index].clone();
        let rate = (if req.kind == Kind::Enter { ENTER_RATE } else { 1.0 }) * (1.0 + ((self.rng)() * 2.0 - 1.0) * PITCH_JITTER);
        let gain = req.volume.gain() * req.timbre.gain() * (1.0 + ((self.rng)() * 2.0 - 1.0) * GAIN_JITTER);
        let offset_seconds = sound.offset_seconds;
        let voice = Voice {
            pos: offset_seconds * f64::from(sound.sample_rate),
            step: rate * f64::from(sound.sample_rate) / f64::from(output.info.sample_rate),
            gain: gain as f32,
            received: req.received,
            started: false,
            active: output.active.clone(),
            sound,
        };
        output.active.fetch_add(1, Ordering::SeqCst);
        if output.tx.send(voice).is_err() {
            // 混ぜ器がなくなっている（出力が止まった）。次のキーで開き直す。
            self.close("output-error");
            self.next_reason = "after-error";
            return KeyOutcome::OpenFailed;
        }
        self.last_index.insert(req.timbre, index);
        self.last_at = Some(req.received);
        self.announce_open();
        KeyOutcome::Played { index, rate, gain, offset_seconds }
    }

    /// 設定がオフになった。出力を閉じて、素材を捨てる（次にオンになったら、画面が素材を渡し直す）。
    pub fn release(&mut self, reason: &'static str) {
        self.close(reason);
        self.assets.clear();
        self.last_index.clear();
        self.last_at = None;
        self.next_reason = "after-setting-off";
        self.health.failed.store(false, Ordering::SeqCst);
    }

    /// 1 秒ごと、またはメッセージのあとに呼ぶ。旗の確認、出力を開いた記録の仕上げ、1 分ごとの計測のまとめ。
    pub fn tick(&mut self, now: Instant) {
        let enabled = self.log.enabled();
        self.stats.set_enabled(enabled);
        self.consume_signals();
        self.announce_open();
        if now.saturating_duration_since(self.last_summary) < SUMMARY_INTERVAL {
            return;
        }
        self.last_summary = now;
        let stats = self.stats.clone();
        for (name, hist) in [("sound.native.handoff", &stats.handoff), ("sound.native.mix-start", &stats.mix_start), ("sound.native.os-latency", &stats.os_latency)] {
            // 無効の間にたまった分は、書かずに捨てる。
            let Some(s) = hist.drain() else { continue };
            if enabled {
                self.log.event(
                    "info",
                    "perf",
                    name,
                    &data(&[("count", s.count.into()), ("p50_ms", s.p50_ms.into()), ("p95_ms", s.p95_ms.into()), ("max_ms", s.max_ms.into()), ("total_ms", s.total_ms.into()), ("slow", 0.into())]),
                );
            }
        }
    }
}

// ---- 専用のスレッドと、コマンドの入口 ----

enum Msg {
    Load { timbre: Timbre, files: Vec<Vec<u8>>, reply: SyncSender<Result<LoadOutcome, String>> },
    Key(KeyRequest),
    Release,
}

/// Tauri の管理状態（複製しても同じ状態を指す）。スレッドは、最初の素材を受け取るときに作る（設定がオフの間は、スレッドも作らない）。
#[derive(Clone)]
pub struct TypingSound(Arc<Shared>);

impl std::ops::Deref for TypingSound {
    type Target = Shared;
    fn deref(&self) -> &Shared {
        &self.0
    }
}

impl TypingSound {
    pub fn new(log: LogState) -> TypingSound {
        TypingSound(Arc::new(Shared { tx: Mutex::new(None), health: Arc::new(Health::default()), stats: Arc::new(Stats::default()), log }))
    }
}

pub struct Shared {
    tx: Mutex<Option<Sender<Msg>>>,
    health: Arc<Health>,
    stats: Arc<Stats>,
    log: LogState,
}

fn xorshift_rng() -> Box<dyn FnMut() -> f64 + Send> {
    let mut state = SystemTime::now().duration_since(UNIX_EPOCH).map_or(0x9E37_79B9_7F4A_7C15, |d| d.as_nanos() as u64) | 1;
    Box::new(move || {
        state ^= state << 13;
        state ^= state >> 7;
        state ^= state << 17;
        (state >> 11) as f64 / (1u64 << 53) as f64
    })
}

#[cfg(not(feature = "isolation-probe"))]
fn default_backend() -> CpalBackend {
    CpalBackend
}

#[cfg(feature = "isolation-probe")]
fn default_backend() -> SilentBackend {
    SilentBackend
}

fn run_thread<B: OutputBackend>(mut engine: Engine<B>, rx: Receiver<Msg>, health: Arc<Health>) {
    loop {
        let message = match rx.recv_timeout(Duration::from_secs(1)) {
            Ok(m) => Some(m),
            Err(RecvTimeoutError::Timeout) => None,
            Err(RecvTimeoutError::Disconnected) => return,
        };
        // 内部の失敗（パニック）でスレッドが止まらないようにする。画面には、次のキーの失敗で知らせる（Web Audio に切り替わる）。
        let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            match message {
                Some(Msg::Load { timbre, files, reply }) => {
                    let _ = reply.send(engine.load(timbre, files));
                }
                Some(Msg::Key(req)) => {
                    engine.key(req);
                }
                Some(Msg::Release) => engine.release("setting-off"),
                None => {}
            }
            engine.tick(Instant::now());
        }));
        if result.is_err() {
            health.failed.store(true, Ordering::SeqCst);
        }
    }
}

impl Shared {
    fn sender(&self, create: bool) -> Option<Sender<Msg>> {
        let mut guard = self.tx.lock().unwrap_or_else(|e| e.into_inner());
        if guard.is_none() && create {
            let (tx, rx) = mpsc::channel();
            let (log, stats, health) = (Arc::new(self.log.clone()), self.stats.clone(), self.health.clone());
            // エンジンは、出力の流れ（スレッドを渡れない）を持つので、スレッドの中で作る。
            let spawned = std::thread::Builder::new().name("typing-sound".into()).spawn(move || {
                let engine = Engine::new(default_backend(), log, stats, health.clone(), xorshift_rng(), Instant::now());
                run_thread(engine, rx, health)
            });
            if spawned.is_err() {
                return None;
            }
            *guard = Some(tx);
        }
        guard.clone()
    }

    /// 素材を渡す。読み込みの結果（読めた数）を待って返す。1 つも読めなければ Err。
    pub fn load(&self, timbre: Timbre, files: Vec<Vec<u8>>) -> Result<LoadOutcome, CommandError> {
        let tx = self.sender(true).ok_or_else(|| CommandError::new(ErrorKind::Io, "typing sound thread unavailable"))?;
        let (reply, answer) = mpsc::sync_channel(1);
        tx.send(Msg::Load { timbre, files, reply }).map_err(|_| CommandError::new(ErrorKind::Io, "typing sound thread stopped"))?;
        match answer.recv_timeout(Duration::from_secs(10)) {
            Ok(Ok(outcome)) => Ok(outcome),
            Ok(Err(message)) => Err(CommandError::new(ErrorKind::InvalidInput, message)),
            Err(_) => Err(CommandError::new(ErrorKind::Io, "typing sound load timed out")),
        }
    }

    /// 鳴らす要求を出す。待たない。出力を開けなかった、またはスレッドが止まっているときは Err（画面が Web Audio に切り替える）。
    pub fn key(&self, kind: Kind, volume: Volume, timbre: Timbre, handoff_ms: Option<f64>, received: Instant) -> Result<(), CommandError> {
        if self.health.failed.load(Ordering::SeqCst) {
            return Err(CommandError::new(ErrorKind::Io, "native output unavailable"));
        }
        let Some(tx) = self.sender(false) else { return Err(CommandError::new(ErrorKind::NotAllowed, "no sounds loaded")) };
        tx.send(Msg::Key(KeyRequest { kind, volume, timbre, received, handoff_ms })).map_err(|_| CommandError::new(ErrorKind::Io, "typing sound thread stopped"))
    }

    /// 設定がオフになった。出力を閉じて素材を捨てるよう頼む（待たない）。
    pub fn release(&self) -> Result<(), CommandError> {
        self.health.failed.store(false, Ordering::SeqCst);
        if let Some(tx) = self.sender(false) {
            let _ = tx.send(Msg::Release);
        }
        Ok(())
    }

    #[cfg(test)]
    fn stats(&self) -> Arc<Stats> {
        self.stats.clone()
    }
}

/// 画面が渡した時刻（UNIX 時間のミリ秒）から、いままでの経過（ミリ秒）。使えない値（有限でない、負、1 分より前）は None。
pub fn handoff_ms(sent_at_ms: Option<f64>, now: SystemTime) -> Option<f64> {
    let sent = sent_at_ms.filter(|v| v.is_finite())?;
    let now_ms = now.duration_since(UNIX_EPOCH).ok()?.as_secs_f64() * 1000.0;
    let delta = now_ms - sent;
    if (-5.0..60_000.0).contains(&delta) {
        Some(delta.max(0.0))
    } else {
        None
    }
}

/// base64 の素材を WAV のバイト列に戻す（個数と大きさの上限つき）。
pub fn decode_sounds(encoded: &[String]) -> Result<Vec<Vec<u8>>, CommandError> {
    use base64::{engine::general_purpose::STANDARD, Engine as _};
    if encoded.is_empty() || encoded.len() > MAX_SOUNDS_PER_LOAD {
        return Err(CommandError::new(ErrorKind::InvalidInput, "sound count out of range"));
    }
    encoded
        .iter()
        .map(|s| {
            if s.len() > MAX_SOUND_BASE64_CHARS {
                return Err(CommandError::new(ErrorKind::InvalidInput, "sound too large"));
            }
            STANDARD.decode(s).map_err(|_| CommandError::new(ErrorKind::InvalidInput, "sound is not base64"))
        })
        .collect()
}

#[cfg(test)]
mod tests;
