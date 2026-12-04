//! typing_sound.rs の単体テスト。出力は、メモリに書き出す偽物（MemoryBackend）。本物の出力機器は開かない。

use super::*;
use std::path::PathBuf;
use std::sync::atomic::AtomicBool;

// ---- 偽の出力 ----

struct Shared {
    mixer: Mutex<Option<Mixer>>,
    signals: Mutex<Option<Arc<Signals>>>,
    opens: AtomicUsize,
    closes: AtomicUsize,
    /// 次の open を失敗させる回数。
    fail_remaining: AtomicUsize,
    /// open を呼ばれた回数（失敗を含む）。
    attempts: AtomicUsize,
    /// 最初のコールバックのフレーム数（0 は、まだコールバックが来ていない）。
    first_callback_frames: Arc<AtomicU32>,
}

#[derive(Clone)]
struct MemoryBackend(Arc<Shared>);

struct CloseCounter(Arc<Shared>);
impl Drop for CloseCounter {
    fn drop(&mut self) {
        self.0.closes.fetch_add(1, Ordering::SeqCst);
    }
}

const OUT_RATE: u32 = 48_000;

impl OutputBackend for MemoryBackend {
    fn open(&mut self, mixer: Mixer, signals: Arc<Signals>) -> Result<OpenedOutput, OpenError> {
        self.0.attempts.fetch_add(1, Ordering::SeqCst);
        if self.0.fail_remaining.load(Ordering::SeqCst) > 0 {
            self.0.fail_remaining.fetch_sub(1, Ordering::SeqCst);
            return Err(OpenError { label: "DeviceNotAvailable" });
        }
        *self.0.mixer.lock().unwrap() = Some(mixer);
        *self.0.signals.lock().unwrap() = Some(signals);
        self.0.opens.fetch_add(1, Ordering::SeqCst);
        Ok(OpenedOutput { info: OutputInfo { sample_rate: OUT_RATE, channels: 2 }, guard: Box::new(CloseCounter(self.0.clone())), first_callback_frames: self.0.first_callback_frames.clone() })
    }
}

impl MemoryBackend {
    fn new() -> MemoryBackend {
        MemoryBackend(Arc::new(Shared { mixer: Mutex::new(None), signals: Mutex::new(None), opens: AtomicUsize::new(0), closes: AtomicUsize::new(0), fail_remaining: AtomicUsize::new(0), attempts: AtomicUsize::new(0), first_callback_frames: Arc::new(AtomicU32::new(256)) }))
    }
    fn fail_opens(&self, times: usize) {
        self.0.fail_remaining.store(times, Ordering::SeqCst);
    }
    fn attempts(&self) -> usize {
        self.0.attempts.load(Ordering::SeqCst)
    }
    fn opens(&self) -> usize {
        self.0.opens.load(Ordering::SeqCst)
    }
    fn closes(&self) -> usize {
        self.0.closes.load(Ordering::SeqCst)
    }
    /// 出力を frames フレーム分回して、チャンネルを交互に並べた標本を返す（OS の遅れは 5 ms とする）。
    fn render(&self, frames: usize) -> Vec<f32> {
        let mut out = vec![0.0f32; frames * 2];
        let mut guard = self.0.mixer.lock().unwrap();
        guard.as_mut().expect("the output is open").render(&mut out, 2, Some(Duration::from_millis(5)));
        out
    }
    fn signals(&self) -> Arc<Signals> {
        self.0.signals.lock().unwrap().clone().expect("the output is open")
    }
}

// ---- 偽のログ ----

#[derive(Default)]
struct VecSink {
    enabled: AtomicBool,
    lines: Mutex<Vec<(String, String, String, Map<String, Value>)>>,
}

impl LogSink for VecSink {
    fn enabled(&self) -> bool {
        self.enabled.load(Ordering::SeqCst)
    }
    fn event(&self, level: &str, source: &str, event: &str, data: &Map<String, Value>) {
        self.lines.lock().unwrap().push((level.into(), source.into(), event.into(), data.clone()));
    }
}

impl VecSink {
    fn events(&self, source: &str) -> Vec<(String, String, Map<String, Value>)> {
        self.lines.lock().unwrap().iter().filter(|l| l.1 == source).map(|l| (l.0.clone(), l.2.clone(), l.3.clone())).collect()
    }
    fn names(&self, source: &str) -> Vec<String> {
        self.events(source).into_iter().map(|e| e.1).collect()
    }
    fn find(&self, source: &str, event: &str) -> Vec<Map<String, Value>> {
        self.events(source).into_iter().filter(|e| e.1 == event).map(|e| e.2).collect()
    }
}

// ---- 部品 ----

fn wav_bytes(samples: &[i16], rate: u32) -> Vec<u8> {
    let data_len = (samples.len() * 2) as u32;
    let mut v = Vec::new();
    v.extend(b"RIFF");
    v.extend((36 + data_len).to_le_bytes());
    v.extend(b"WAVE");
    v.extend(b"fmt ");
    v.extend(16u32.to_le_bytes());
    v.extend(1u16.to_le_bytes());
    v.extend(1u16.to_le_bytes());
    v.extend(rate.to_le_bytes());
    v.extend((rate * 2).to_le_bytes());
    v.extend(2u16.to_le_bytes());
    v.extend(16u16.to_le_bytes());
    v.extend(b"data");
    v.extend(data_len.to_le_bytes());
    for s in samples {
        v.extend(s.to_le_bytes());
    }
    v
}

/// 一定の大きさ（0.5）が frames フレーム続く素材。
fn constant(frames: usize, rate: u32) -> Vec<u8> {
    wav_bytes(&vec![16384i16; frames], rate)
}

fn constant_rng(value: f64) -> Box<dyn FnMut() -> f64 + Send> {
    Box::new(move || value)
}

fn sequence_rng(values: Vec<f64>) -> Box<dyn FnMut() -> f64 + Send> {
    let mut i = 0;
    Box::new(move || {
        let v = values[i % values.len()];
        i += 1;
        v
    })
}

struct Rig {
    engine: Engine<MemoryBackend>,
    backend: MemoryBackend,
    sink: Arc<VecSink>,
    stats: Arc<Stats>,
    base: Instant,
}

fn rig(rng: Box<dyn FnMut() -> f64 + Send>) -> Rig {
    let backend = MemoryBackend::new();
    let sink = Arc::new(VecSink::default());
    sink.enabled.store(true, Ordering::SeqCst);
    let stats = Arc::new(Stats::default());
    let base = Instant::now();
    // 開いた直後の機器の変更を無視する間は、テストでは 0（無視するテストは、別に縮めた値で作る）。
    let engine = Engine::new(backend.clone(), sink.clone(), stats.clone(), rng, base).with_device_settle(Duration::ZERO);
    Rig { engine, backend, sink, stats, base }
}

impl Rig {
    fn req(&self, at_ms: u64, kind: Kind, volume: Volume, timbre: Timbre) -> KeyRequest {
        KeyRequest { kind, volume, timbre, received: self.base + Duration::from_millis(at_ms), handoff_ms: None }
    }
    fn key(&mut self, at_ms: u64) -> KeyOutcome {
        let r = self.req(at_ms, Kind::Key, Volume::High, Timbre::Keyboard);
        self.engine.key(r)
    }
    fn load_constant(&mut self, timbre: Timbre, frames: usize, rate: u32) {
        let outcome = self.engine.load(timbre, &[constant(frames, rate)]).expect("loads");
        assert_eq!(outcome, LoadOutcome { ok: 1, failed: 0 });
    }
}

fn played(outcome: &KeyOutcome) -> (usize, f64, f64, f64) {
    match outcome {
        KeyOutcome::Played { index, rate, gain, offset_seconds } => (*index, *rate, *gain, *offset_seconds),
        other => panic!("expected Played, got {other:?}"),
    }
}

fn close(a: f64, b: f64, tolerance: f64) -> bool {
    (a - b).abs() <= tolerance
}

// ---- 鳴り始めの位置（onset.test.ts と同じ場合） ----

const SR: f64 = 1000.0;

fn wave(frames: usize, points: &[(usize, f32)]) -> Vec<f32> {
    let mut out = vec![0.0f32; frames];
    for &(i, v) in points {
        out[i] = v;
    }
    out
}

#[test]
fn onset_follows_the_javascript_rules() {
    assert_eq!(ONSET_THRESHOLD_RATIO, 0.1);
    assert_eq!(ONSET_LEAD_SECONDS, 0.002);
    // 最大値 1.0 → 閾値 0.1。0.05 は超えない。0.2 が最初に超える点（40 ms）。2 ms 前で 38 ms。
    assert!(close(onset_offset_seconds(&[&wave(200, &[(10, 0.05), (40, 0.2), (45, 1.0)])], SR), 0.038, 1e-12));
    // 閾値ちょうどは超えたことにならない（倍精度の 0.1。f32 の 0.1 は 0.1 より少し大きいので、10% を超える点は別に作る）。
    let peak = wave(100, &[(20, 0.09), (30, 1.0)]);
    assert!(close(onset_offset_seconds(&[&peak], SR), 0.028, 1e-12));
    // 絶対値で見る。
    assert!(close(onset_offset_seconds(&[&wave(100, &[(25, -0.5), (60, 0.9)])], SR), 0.023, 1e-12));
    // 頭に無音がなければ 0。立ち上がりが 2 ms 以内でも 0 より下がらない。
    assert_eq!(onset_offset_seconds(&[&wave(100, &[(0, 0.9), (10, 1.0)])], SR), 0.0);
    assert_eq!(onset_offset_seconds(&[&wave(100, &[(1, 1.0)])], SR), 0.0);
    assert_eq!(onset_offset_seconds(&[&wave(100, &[(2, 1.0)])], SR), 0.0);
    assert!(close(onset_offset_seconds(&[&wave(100, &[(3, 1.0)])], SR), 0.001, 1e-12));
    // 無音、標本なし、チャンネルなし。
    assert_eq!(onset_offset_seconds(&[&vec![0.0f32; 500]], SR), 0.0);
    assert_eq!(onset_offset_seconds(&[&[]], SR), 0.0);
    assert_eq!(onset_offset_seconds(&[], SR), 0.0);
    // 2 チャンネル: 左は 30 ms に 0.3、右は 50 ms に 1.0。最大値は右の 1.0 → 閾値 0.1 → 左の 30 ms が立ち上がり。
    let left = wave(200, &[(30, 0.3)]);
    let right = wave(200, &[(50, 1.0)]);
    assert!(close(onset_offset_seconds(&[&left, &right], SR), 0.028, 1e-12));
    assert!(close(onset_offset_seconds(&[&wave(200, &[(30, 0.05)]), &right], SR), 0.048, 1e-12));
    // 長さの違うチャンネル。
    assert!(close(onset_offset_seconds(&[&wave(10, &[]), &wave(100, &[(40, 1.0)])], SR), 0.038, 1e-12));
    // NaN は無視する。標本化周波数が不正なら 0。
    assert!(close(onset_offset_seconds(&[&wave(100, &[(20, f32::NAN), (50, 1.0)])], SR), 0.048, 1e-12));
    for bad in [0.0, -1.0, f64::NAN, f64::INFINITY] {
        assert_eq!(onset_offset_seconds(&[&wave(100, &[(50, 1.0)])], bad), 0.0, "{bad}");
    }
    // 標本化周波数での換算（48 kHz の 1440 フレーム目は 30 ms）。
    assert!(close(onset_offset_seconds(&[&wave(48_000, &[(1440, 1.0)])], 48_000.0), 0.028, 1e-12));
}

// ---- 実物の素材（鳴り始めの位置の表と、実物の WAV が食い違わないことは、ここで見る） ----

/// 素材ごとの鳴り始めの位置（秒、小数 6 桁）。
const ASSET_ONSETS: &[(&str, &str, f64)] = include!("asset_onsets.in");

fn sounds_dir() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../src/features/typing-sound/sounds")
}

#[test]
fn the_real_assets_decode_and_have_the_expected_onsets() {
    assert_eq!(ASSET_ONSETS.len(), 18);
    for (timbre, file, expected) in ASSET_ONSETS {
        let dir = if *timbre == "typewriter" { sounds_dir().join("typewriter") } else { sounds_dir() };
        let bytes = std::fs::read(dir.join(file)).unwrap_or_else(|e| panic!("{file}: {e}"));
        let sound = SoundData::from_wav(bytes).unwrap_or_else(|e| panic!("{file}: {e}"));
        assert!(sound.frames() > 1000, "{file}");
        let got = (sound.offset_seconds() * 1e6).round() / 1e6;
        assert!(close(got, *expected, 1e-9), "{file}: {got} != {expected}");
    }
}

/// 同梱する素材（src の下の WAV）は、表の 18 個だけ。表にないものを足したり、表のものを外したりしたら、ここで気づく
/// （画面の側は素材の URL の一覧だけを持ち、鳴り始めの位置の表は持たない）。加工前の録音は、タイプライターの original/ に 8 個。
#[test]
fn the_wav_files_in_the_sources_are_exactly_the_ones_in_the_onset_table() {
    let wavs_in = |dir: PathBuf| {
        let mut names: Vec<String> = std::fs::read_dir(&dir)
            .unwrap_or_else(|e| panic!("{}: {e}", dir.display()))
            .filter_map(|entry| entry.ok())
            .filter(|entry| entry.path().extension().is_some_and(|ext| ext == "wav"))
            .map(|entry| entry.file_name().to_string_lossy().into_owned())
            .collect();
        names.sort();
        names
    };
    let table = |timbre: &str| {
        let mut names: Vec<String> = ASSET_ONSETS.iter().filter(|(t, ..)| *t == timbre).map(|(_, file, _)| (*file).to_string()).collect();
        names.sort();
        names
    };
    assert_eq!(wavs_in(sounds_dir()), table("keyboard"));
    assert_eq!(wavs_in(sounds_dir().join("typewriter")), table("typewriter"));
    assert_eq!(wavs_in(sounds_dir().join("typewriter/original")).len(), 8);
    assert_eq!((table("keyboard").len(), table("typewriter").len()), (10, 8));
}

// ---- 鳴らし方 ----

#[test]
fn volume_times_timbre_gain_sets_the_amplitude_without_jitter() {
    for (volume, vg) in [(Volume::Low, 0.25), (Volume::Medium, 0.5), (Volume::High, 1.0)] {
        for (timbre, tg) in [(Timbre::Keyboard, 1.0), (Timbre::Typewriter, 1.15)] {
            let mut r = rig(constant_rng(0.5));
            r.load_constant(timbre, 4800, OUT_RATE);
            let request = r.req(0, Kind::Key, volume, timbre);
            let (_, rate, gain, offset) = played(&r.engine.key(request));
            assert!(close(gain, vg * tg, 1e-12), "{volume:?} {timbre:?}: {gain}");
            assert_eq!(rate, 1.0);
            assert_eq!(offset, 0.0);
            let out = r.backend.render(64);
            let expected = 0.5 * vg * tg;
            for v in &out {
                assert!(close(f64::from(*v), expected, 1e-4), "{volume:?} {timbre:?}: {v} != {expected}");
            }
        }
    }
}

#[test]
fn jitter_spans_plus_minus_4_percent_pitch_and_10_percent_gain() {
    // 素材が 1 つのとき、選ぶための乱数は使わない。乱数の順は、高さ、大きさ。
    let mut low = rig(sequence_rng(vec![0.0, 0.0]));
    low.load_constant(Timbre::Keyboard, 4800, OUT_RATE);
    let (_, rate, gain, _) = played(&low.key(0));
    assert!(close(rate, 0.96, 1e-12) && close(gain, 0.9, 1e-12), "{rate} {gain}");
    let mut high = rig(sequence_rng(vec![1.0, 1.0]));
    high.load_constant(Timbre::Keyboard, 4800, OUT_RATE);
    let (_, rate, gain, _) = played(&high.key(0));
    assert!(close(rate, 1.04, 1e-12) && close(gain, 1.1, 1e-12), "{rate} {gain}");
    // 出力は 1 を超えない（大きさ 1.1 でも 0.5 × 1.1 = 0.55）。
    let out = high.backend.render(32);
    assert!(out.iter().all(|v| close(f64::from(*v), 0.55, 1e-4)));
}

/// 出力に出た、0 でない最初のフレームから最後までのフレーム数（素材の長さ ÷ 再生速度）。
fn audible_frames(r: &Rig) -> usize {
    let mut total = 0;
    loop {
        let out = r.backend.render(480);
        total += out.chunks(2).filter(|f| f[0] != 0.0).count();
        if out.chunks(2).any(|f| f[0] == 0.0) {
            return total;
        }
    }
}

#[test]
fn pitch_changes_how_long_the_sound_lasts() {
    // 4800 フレーム（48 kHz の出力と同じ速さ）。Enter は 0.8 倍速で 6000 フレーム。
    let mut enter = rig(constant_rng(0.5));
    enter.load_constant(Timbre::Keyboard, 4800, OUT_RATE);
    let request = enter.req(0, Kind::Enter, Volume::High, Timbre::Keyboard);
    let (_, rate, _, _) = played(&enter.engine.key(request));
    assert!(close(rate, ENTER_RATE, 1e-12));
    let frames = audible_frames(&enter);
    assert!((5998..=6002).contains(&frames), "{frames}");
    // 揺れの上限 1.04 倍速: 4800 / 1.04 = 4615.4。
    let mut fast = rig(sequence_rng(vec![1.0, 0.5]));
    fast.load_constant(Timbre::Keyboard, 4800, OUT_RATE);
    played(&fast.key(0));
    let frames = audible_frames(&fast);
    assert!((4613..=4617).contains(&frames), "{frames}");
    // 素材の標本化周波数が出力と違うときは、周波数の比で進む（24 kHz の素材は 2 倍の長さ）。
    let mut slow = rig(constant_rng(0.5));
    slow.load_constant(Timbre::Keyboard, 2400, 24_000);
    played(&slow.key(0));
    let frames = audible_frames(&slow);
    assert!((4798..=4802).contains(&frames), "{frames}");
}

#[test]
fn the_silent_head_of_a_recording_is_skipped() {
    // 44.1 kHz の素材。先頭の 1000 フレームは無音、そのあとは 0.5。立ち上がりは 1000 フレーム目（22.68 ms）、2 ms 前は 20.68 ms（912 フレーム目）。
    let mut samples = vec![0i16; 1000];
    samples.extend(vec![16384i16; 2000]);
    let backend = MemoryBackend::new();
    let sink = Arc::new(VecSink::default());
    let mut engine = Engine::new(backend.clone(), sink, Arc::new(Stats::default()), constant_rng(0.5), Instant::now());
    engine.load(Timbre::Keyboard, &[wav_bytes(&samples, 44_100)]).unwrap();
    let base = Instant::now();
    let (_, _, _, offset) = played(&engine.key(KeyRequest { kind: Kind::Key, volume: Volume::High, timbre: Timbre::Keyboard, received: base, handoff_ms: None }));
    assert!(close(offset, 1000.0 / 44_100.0 - 0.002, 1e-9), "{offset}");
    // 出力の標本化周波数は 48 kHz。素材の 912 フレーム目は、出力の 0 フレーム目。無音の 88 フレーム分（素材の時間）が、出力では 88 × 48000 / 44100 フレーム。
    let out = backend.render(400);
    let first = out.chunks(2).position(|f| f[0] != 0.0).unwrap();
    let expected = (88.0 * 48_000.0 / 44_100.0) as usize;
    assert!(first.abs_diff(expected) <= 2, "{first} vs {expected}");
    assert!(first > 0);
}

#[test]
fn short_intervals_are_thinned_out_and_a_thinned_key_does_not_move_the_baseline() {
    let mut r = rig(constant_rng(0.5));
    r.load_constant(Timbre::Keyboard, 48_000, OUT_RATE);
    assert!(matches!(r.key(0), KeyOutcome::Played { .. }));
    assert_eq!(r.key(20), KeyOutcome::Throttled);
    assert_eq!(r.key(29), KeyOutcome::Throttled);
    // 間引いたキーは基準を動かさない: 0 から 30 ms で鳴る（20 から数えるなら 50）。
    assert!(matches!(r.key(30), KeyOutcome::Played { .. }));
    assert_eq!(r.key(59), KeyOutcome::Throttled);
    assert!(matches!(r.key(60), KeyOutcome::Played { .. }));
    assert_eq!(MIN_INTERVAL_MS, 30);
}

#[test]
fn at_most_8_sounds_play_at_once() {
    let mut r = rig(constant_rng(0.5));
    // 1 秒の素材。出力を回さない間は、鳴り終わらない。
    r.load_constant(Timbre::Keyboard, 48_000, OUT_RATE);
    for i in 0..MAX_VOICES as u64 {
        assert!(matches!(r.key(i * 30), KeyOutcome::Played { .. }), "key {i}");
    }
    assert_eq!(r.key(8 * 30), KeyOutcome::VoiceLimit);
    // 8 個が出力に混ざる（上限を超えた音は混ざらない）。1 個の大きさは 0.5。
    let out = r.backend.render(16);
    assert!(out.iter().all(|v| close(f64::from(*v), 1.0, 1e-6)), "clamped at full scale: {:?}", &out[..4]);
    // 8 個が鳴り終わるまで回すと、また鳴らせる。
    for _ in 0..200 {
        r.backend.render(480);
    }
    assert!(matches!(r.key(9 * 30 + 1000), KeyOutcome::Played { .. }));
    assert_eq!(MAX_VOICES, 8);
}

#[test]
fn the_sum_of_voices_is_the_sum_of_their_gains() {
    // 3 つ鳴らして、混ざった大きさを見る（0.5 × 0.25 を 3 つ = 0.375）。
    let mut r = rig(constant_rng(0.5));
    r.load_constant(Timbre::Keyboard, 48_000, OUT_RATE);
    for i in 0..3u64 {
        let request = r.req(i * 30, Kind::Key, Volume::Low, Timbre::Keyboard);
        assert!(matches!(r.engine.key(request), KeyOutcome::Played { .. }));
    }
    let out = r.backend.render(8);
    assert!(out.iter().all(|v| close(f64::from(*v), 0.375, 1e-5)), "{:?}", &out[..4]);
}

#[test]
fn the_pick_never_repeats_the_previous_sound_and_uses_all_of_them() {
    // pick_index 単体。
    let pick = |count: usize, last: Option<usize>, v: f64| pick_index(count, last, &mut || v);
    assert_eq!(pick(1, None, 0.9), 0);
    assert_eq!(pick(5, None, 0.0), 0);
    assert_eq!(pick(5, None, 0.999), 4);
    assert_eq!([0.0, 0.25, 0.5, 0.99].map(|v| pick(5, Some(2), v)), [0, 1, 3, 4]);
    assert_eq!(pick(2, Some(0), 0.0), 1);
    assert_eq!(pick(2, Some(1), 0.999), 0);
    // 素材 5 つで 300 回。ばらばらな乱数でも、直前と同じにならず、5 つとも使う。
    let mut state = 12345u64;
    let rng: Box<dyn FnMut() -> f64 + Send> = Box::new(move || {
        state = state.wrapping_mul(6364136223846793005).wrapping_add(1442695040888963407);
        (state >> 11) as f64 / (1u64 << 53) as f64
    });
    let mut r = rig(rng);
    let files: Vec<Vec<u8>> = (1..=5).map(|n| wav_bytes(&vec![(n * 1000) as i16; 480], OUT_RATE)).collect();
    r.engine.load(Timbre::Keyboard, &files).unwrap();
    let mut last = None;
    let mut seen = [false; 5];
    for n in 0..300u64 {
        let (index, ..) = played(&r.key(n * 40));
        assert_ne!(Some(index), last, "key {n}");
        seen[index] = true;
        last = Some(index);
        r.backend.render(2400);
    }
    assert!(seen.iter().all(|s| *s), "{seen:?}");
}

// ---- 出力の開閉 ----

#[test]
fn the_output_opens_at_the_first_sound_and_closes_with_the_setting() {
    let mut r = rig(constant_rng(0.5));
    r.load_constant(Timbre::Keyboard, 4800, OUT_RATE);
    assert_eq!((r.backend.opens(), r.backend.closes()), (0, 0), "loading the sounds does not open the output");
    assert!(!r.engine.is_open());
    assert!(matches!(r.key(0), KeyOutcome::Played { .. }));
    assert_eq!((r.backend.opens(), r.backend.closes()), (1, 0));
    assert!(matches!(r.key(40), KeyOutcome::Played { .. }));
    assert_eq!(r.backend.opens(), 1, "later keys reuse the output");
    // オフ: 出力を閉じて、素材を捨てる。
    r.engine.release("setting-off");
    assert_eq!((r.backend.opens(), r.backend.closes()), (1, 1));
    assert!(!r.engine.is_open());
    assert_eq!(r.key(100), KeyOutcome::NoAssets);
    assert_eq!(r.backend.opens(), 1, "no output is opened while the setting is off");
    // 次にオンになったら、素材を渡し直し、最初のキーで開き直す。
    r.load_constant(Timbre::Keyboard, 4800, OUT_RATE);
    assert!(matches!(r.key(200), KeyOutcome::Played { .. }));
    assert_eq!(r.backend.opens(), 2);
    let opened = r.sink.find("typing-sound", "native.output-opened");
    assert_eq!(opened.len(), 2);
    assert_eq!(opened[0]["reason"], "first-key");
    assert_eq!(opened[1]["reason"], "after-setting-off");
    assert_eq!(opened[0]["sample_rate"], OUT_RATE);
    assert_eq!(opened[0]["channels"], 2);
    assert_eq!(opened[0]["buffer_frames"], 256);
    let closed = r.sink.find("typing-sound", "native.output-closed");
    assert_eq!(closed.len(), 1);
    assert_eq!(closed[0]["reason"], "setting-off");
}

#[test]
fn the_buffer_size_is_logged_when_the_first_callback_has_come_without_holding_up_the_keys() {
    let mut r = rig(constant_rng(0.5));
    r.backend.0.first_callback_frames.store(0, Ordering::SeqCst);
    r.load_constant(Timbre::Keyboard, 48_000, OUT_RATE);
    let started = Instant::now();
    assert!(matches!(r.key(0), KeyOutcome::Played { .. }));
    assert!(matches!(r.key(40), KeyOutcome::Played { .. }));
    assert!(started.elapsed() < Duration::from_millis(50), "the keys do not wait for the first callback");
    assert!(r.sink.find("typing-sound", "native.output-opened").is_empty());
    // 最初のコールバックが来たあとの tick（または次のキー）で、バッファの大きさつきで書く。
    r.backend.0.first_callback_frames.store(480, Ordering::SeqCst);
    r.engine.tick(r.base + Duration::from_secs(1));
    let opened = r.sink.find("typing-sound", "native.output-opened");
    assert_eq!(opened.len(), 1);
    assert_eq!(opened[0]["buffer_frames"], 480);
    r.engine.tick(r.base + Duration::from_secs(2));
    assert_eq!(r.sink.find("typing-sound", "native.output-opened").len(), 1, "written once");
}

#[test]
fn a_timbre_without_sounds_does_not_open_the_output() {
    let mut r = rig(constant_rng(0.5));
    r.load_constant(Timbre::Keyboard, 4800, OUT_RATE);
    let request = r.req(0, Kind::Key, Volume::High, Timbre::Typewriter);
    assert_eq!(r.engine.key(request), KeyOutcome::NoAssets);
    assert_eq!(r.backend.opens(), 0);
}

#[test]
fn after_an_output_error_the_next_key_reopens_the_output() {
    let mut r = rig(constant_rng(0.5));
    r.load_constant(Timbre::Keyboard, 4800, OUT_RATE);
    assert!(matches!(r.key(0), KeyOutcome::Played { .. }));
    r.backend.signals().report_error("DeviceNotAvailable");
    // 旗を立てただけでは、閉じない（鳴らす処理は旗を見ない）。次のキーで閉じる。開き直すのは、間（1 秒）をあけてからのキー。
    assert_eq!((r.backend.opens(), r.backend.closes()), (1, 0));
    assert_eq!(r.key(100), KeyOutcome::Waiting);
    assert_eq!((r.backend.opens(), r.backend.closes()), (1, 1));
    assert!(matches!(r.key(1100), KeyOutcome::Played { .. }));
    assert_eq!((r.backend.opens(), r.backend.closes()), (2, 1));
    let errors = r.sink.find("typing-sound", "native.output-error");
    assert_eq!(errors.len(), 1);
    assert_eq!(errors[0]["error"], "DeviceNotAvailable");
    assert_eq!(r.sink.find("typing-sound", "native.output-closed")[0]["reason"], "output-error");
    assert_eq!(r.sink.find("typing-sound", "native.output-opened")[1]["reason"], "after-error");
    // 開き直したあとは、新しい出力で鳴っている。
    let out = r.backend.render(8);
    assert!(out.iter().all(|v| *v != 0.0));
}

#[test]
fn a_default_device_change_moves_to_the_new_device_at_the_next_key() {
    let mut r = rig(constant_rng(0.5));
    r.load_constant(Timbre::Keyboard, 4800, OUT_RATE);
    assert!(matches!(r.key(0), KeyOutcome::Played { .. }));
    r.backend.signals().report_device_changed();
    assert!(matches!(r.key(100), KeyOutcome::Played { .. }));
    assert_eq!((r.backend.opens(), r.backend.closes()), (2, 1));
    let changed = r.sink.find("typing-sound", "native.device-changed");
    assert_eq!(changed.len(), 1);
    assert_eq!(changed[0]["reopen"], true);
    assert_eq!(r.sink.find("typing-sound", "native.output-closed")[0]["reason"], "device-changed");
    assert_eq!(r.sink.find("typing-sound", "native.output-opened")[1]["reason"], "after-device-change");
    // 旗を使い切ったので、次のキーでは開き直さない。
    assert!(matches!(r.key(200), KeyOutcome::Played { .. }));
    assert_eq!(r.backend.opens(), 2);
}

#[test]
fn a_device_change_right_after_opening_does_not_reopen_the_output() {
    // 開いた直後の通知で、開き直しを繰り返さない（settle の間は、記録だけ）。
    let backend = MemoryBackend::new();
    let sink = Arc::new(VecSink::default());
    sink.enabled.store(true, Ordering::SeqCst);
    let base = Instant::now();
    let mut engine = Engine::new(backend.clone(), sink.clone(), Arc::new(Stats::default()), constant_rng(0.5), base).with_device_settle(Duration::from_millis(200));
    engine.load(Timbre::Keyboard, &[constant(4800, OUT_RATE)]).unwrap();
    let req = |ms: u64| KeyRequest { kind: Kind::Key, volume: Volume::High, timbre: Timbre::Keyboard, received: base + Duration::from_millis(ms), handoff_ms: None };
    assert!(matches!(engine.key(req(0)), KeyOutcome::Played { .. }));
    backend.signals().report_device_changed();
    assert!(matches!(engine.key(req(40)), KeyOutcome::Played { .. }));
    assert_eq!((backend.opens(), backend.closes()), (1, 0));
    let changed = sink.find("typing-sound", "native.device-changed");
    assert_eq!(changed.len(), 1);
    assert_eq!(changed[0]["reopen"], false);
    // 十分に時間がたってからの変更は、次のキーで開き直す。
    std::thread::sleep(Duration::from_millis(250));
    backend.signals().report_device_changed();
    assert!(matches!(engine.key(req(100)), KeyOutcome::Played { .. }));
    assert_eq!((backend.opens(), backend.closes()), (2, 1));
}

#[test]
fn the_audio_callback_does_not_look_at_the_device_flags() {
    let mut r = rig(constant_rng(0.5));
    r.load_constant(Timbre::Keyboard, 48_000, OUT_RATE);
    assert!(matches!(r.key(0), KeyOutcome::Played { .. }));
    let signals = r.backend.signals();
    signals.report_device_changed();
    signals.report_error("DeviceNotAvailable");
    // 混ぜ器は、旗が立っていても、そのまま鳴らし、旗にも触らない（機器の確認は、鳴らす処理に入れない）。
    let out = r.backend.render(16);
    assert!(out.iter().all(|v| close(f64::from(*v), 0.5, 1e-4)));
    assert!(signals.device_changed.load(Ordering::SeqCst) && signals.broken.load(Ordering::SeqCst));
}

// ---- 失敗のあと（Web Audio に切り替えず、間をあけて、あとのキーで開き直す） ----

#[test]
fn the_wait_after_a_failure_starts_at_one_second_doubles_and_stops_at_thirty() {
    let secs = |n: u32| retry_delay(n).as_secs();
    assert_eq!((1..=8).map(secs).collect::<Vec<_>>(), vec![1, 2, 4, 8, 16, 30, 30, 30]);
    assert_eq!(secs(u32::MAX), 30, "a huge count does not overflow");
    assert_eq!((RETRY_INITIAL, RETRY_MAX), (Duration::from_secs(1), Duration::from_secs(30)));
}

#[test]
fn when_the_output_cannot_be_opened_the_key_that_comes_after_the_wait_opens_it_and_sounds() {
    let mut r = rig(constant_rng(0.5));
    r.load_constant(Timbre::Keyboard, 4800, OUT_RATE);
    r.backend.fail_opens(1);
    assert_eq!(r.key(0), KeyOutcome::OpenFailed);
    assert_eq!(r.backend.attempts(), 1);
    // 1 秒たつまでのキーは、開き直さず、鳴らさず、何も書かない。
    for at in [30, 200, 999] {
        assert_eq!(r.key(at), KeyOutcome::Waiting);
    }
    assert_eq!(r.backend.attempts(), 1);
    // 1 秒たったあとの最初のキーが出力を開き、そのキーが鳴る（きっかけのキーが落ちない）。
    let outcome = r.key(1000);
    assert!(matches!(outcome, KeyOutcome::Played { .. }), "{outcome:?}");
    assert_eq!((r.backend.attempts(), r.backend.opens()), (2, 1));
    let out = r.backend.render(8);
    assert!(out.iter().all(|v| close(f64::from(*v), 0.5, 0.06)), "the trigger key is in the output: {out:?}");
    // 書いたのは、失敗の始まり 1 回（理由の名前だけ）と、戻ったこと 1 回（試した回数）。
    let failed = r.sink.find("typing-sound", "native.open-failed");
    assert_eq!(failed.len(), 1);
    assert_eq!(failed[0]["error"], "DeviceNotAvailable");
    let recovered = r.sink.find("typing-sound", "native.recovered");
    assert_eq!(recovered.len(), 1);
    assert_eq!((recovered[0]["what"].as_str(), recovered[0]["attempts"].as_u64()), (Some("output"), Some(2)));
    // 戻ったあとは、失敗の数が消えている（次に壊れたら、また 1 秒から）。
    r.backend.signals().report_error("StreamInvalidated");
    assert_eq!(r.key(2000), KeyOutcome::Waiting);
    assert_eq!(r.key(2999), KeyOutcome::Waiting);
    assert!(matches!(r.key(3000), KeyOutcome::Played { .. }));
}

#[test]
fn repeated_failures_double_the_wait_and_are_not_logged_again() {
    let mut r = rig(constant_rng(0.5));
    r.load_constant(Timbre::Keyboard, 4800, OUT_RATE);
    r.backend.fail_opens(3);
    // 失敗 1（0 ms）→ 1 秒あと。失敗 2（1000 ms）→ 2 秒あと。失敗 3（3000 ms）→ 4 秒あと。
    assert_eq!(r.key(0), KeyOutcome::OpenFailed);
    assert_eq!(r.key(1000), KeyOutcome::OpenFailed);
    assert_eq!(r.key(2999), KeyOutcome::Waiting);
    assert_eq!(r.key(3000), KeyOutcome::OpenFailed);
    assert_eq!(r.key(6999), KeyOutcome::Waiting);
    assert_eq!(r.backend.attempts(), 3);
    assert!(matches!(r.key(7000), KeyOutcome::Played { .. }));
    assert_eq!(r.backend.attempts(), 4);
    assert_eq!(r.sink.find("typing-sound", "native.open-failed").len(), 1, "only the start of the failure is written");
    let recovered = r.sink.find("typing-sound", "native.recovered");
    assert_eq!(recovered.len(), 1);
    assert_eq!(recovered[0]["attempts"].as_u64(), Some(4));
}

#[test]
fn a_long_failure_waits_thirty_seconds_between_attempts_and_never_logs_per_key() {
    let mut r = rig(constant_rng(0.5));
    r.load_constant(Timbre::Keyboard, 4800, OUT_RATE);
    r.backend.fail_opens(usize::MAX);
    let mut at = 0u64;
    let mut attempts_at = Vec::new();
    // 5 分、40 ms ごとにキーを打つ。
    while at <= 300_000 {
        if r.key(at) == KeyOutcome::OpenFailed {
            attempts_at.push(at);
        }
        at += 40;
    }
    // 開き直しの間隔は、1 秒、2、4、8、16、そのあとは 30 秒。
    let gaps: Vec<u64> = attempts_at.windows(2).map(|w| w[1] - w[0]).collect();
    assert_eq!(&gaps[..5], &[1000, 2000, 4000, 8000, 16_000]);
    assert!(gaps[5..].iter().all(|g| (30_000..30_040).contains(g)), "{gaps:?}");
    assert_eq!(r.backend.opens(), 0);
    assert_eq!(r.sink.find("typing-sound", "native.open-failed").len(), 1);
    assert!(r.sink.find("typing-sound", "native.recovered").is_empty());
    // 機器が戻れば、次の機会の最初のキーで鳴る。
    r.backend.fail_opens(0);
    let last = *attempts_at.last().unwrap();
    assert_eq!(r.key(last + 29_000), KeyOutcome::Waiting);
    assert!(matches!(r.key(last + 30_000), KeyOutcome::Played { .. }));
}

#[test]
fn a_failure_after_an_output_error_keeps_waiting_and_does_not_log_the_error_twice() {
    let mut r = rig(constant_rng(0.5));
    r.load_constant(Timbre::Keyboard, 4800, OUT_RATE);
    assert!(matches!(r.key(0), KeyOutcome::Played { .. }));
    r.backend.signals().report_error("DeviceNotAvailable");
    r.backend.fail_opens(1);
    assert_eq!(r.key(100), KeyOutcome::Waiting);
    assert_eq!(r.key(1100), KeyOutcome::OpenFailed);
    // 出力の誤りが失敗の始まり。開き直しの失敗は、続きとして数えるだけ（open-failed は書かない）。
    assert_eq!(r.sink.find("typing-sound", "native.output-error").len(), 1);
    assert!(r.sink.find("typing-sound", "native.open-failed").is_empty());
    assert_eq!(r.key(3099), KeyOutcome::Waiting);
    assert!(matches!(r.key(3100), KeyOutcome::Played { .. }));
    assert_eq!(r.sink.find("typing-sound", "native.recovered")[0]["attempts"].as_u64(), Some(3));
}

#[test]
fn an_output_that_breaks_before_its_first_callback_does_not_count_as_recovered() {
    let mut r = rig(constant_rng(0.5));
    r.load_constant(Timbre::Keyboard, 4800, OUT_RATE);
    r.backend.0.first_callback_frames.store(0, Ordering::SeqCst);
    r.backend.fail_opens(1);
    assert_eq!(r.key(0), KeyOutcome::OpenFailed);
    // 開けたが、最初のコールバックが来ないうちは、戻ったとは書かない。
    assert!(matches!(r.key(1000), KeyOutcome::Played { .. }));
    assert!(r.sink.find("typing-sound", "native.recovered").is_empty());
    // コールバックが来たら、戻ったと書く。
    r.backend.0.first_callback_frames.store(256, Ordering::SeqCst);
    r.engine.tick(r.base + Duration::from_millis(1500));
    assert_eq!(r.sink.find("typing-sound", "native.recovered").len(), 1);
}

#[test]
fn turning_the_setting_off_and_on_clears_the_wait() {
    let mut r = rig(constant_rng(0.5));
    r.load_constant(Timbre::Keyboard, 4800, OUT_RATE);
    r.backend.fail_opens(1);
    assert_eq!(r.key(0), KeyOutcome::OpenFailed);
    assert_eq!(r.key(100), KeyOutcome::Waiting);
    // オフにして、またオンにする（素材を渡し直す）と、待たずに試す。
    r.engine.release("setting-off");
    r.load_constant(Timbre::Keyboard, 4800, OUT_RATE);
    assert!(matches!(r.key(200), KeyOutcome::Played { .. }));
    assert_eq!(r.backend.attempts(), 2);
}

// ---- 素材の読み込み ----

#[test]
fn load_counts_the_files_it_could_not_read() {
    let mut r = rig(constant_rng(0.5));
    let outcome = r.engine.load(Timbre::Keyboard, &[constant(480, OUT_RATE), b"not a wav".to_vec(), constant(480, OUT_RATE)]).unwrap();
    assert_eq!(outcome, LoadOutcome { ok: 2, failed: 1 });
    let lines = r.sink.find("typing-sound", "native.load");
    assert_eq!((lines[0]["ok"].as_u64(), lines[0]["failed"].as_u64()), (Some(2), Some(1)));
    assert_eq!(r.sink.events("typing-sound")[0].0, "warn");
    // 1 つも読めなければ、置かない（すでにある素材は残る）。
    assert!(r.engine.load(Timbre::Keyboard, &[b"x".to_vec()]).is_err());
    assert!(matches!(r.key(0), KeyOutcome::Played { .. }));
    assert!(r.engine.load(Timbre::Typewriter, &[]).is_err());
}

// ---- ログと計測 ----

#[test]
fn nothing_is_logged_per_key_and_repeated_errors_are_limited() {
    let mut r = rig(constant_rng(0.5));
    r.load_constant(Timbre::Keyboard, 480, OUT_RATE);
    for n in 0..200u64 {
        r.key(n * 40);
        r.backend.render(2400);
    }
    // 読み込み 1 件と、出力を開いた 1 件だけ。キーごとには書かない。
    assert_eq!(r.sink.names("typing-sound"), vec!["native.load", "native.output-opened"]);
    // 出力のエラーが続いても、書くのは失敗の始まりの 1 回だけ（待っている間のキーは、鳴らさず、書かない）。
    for n in 0..40u64 {
        r.backend.signals().report_error("StreamInvalidated");
        r.key(10_000 + n * 20);
    }
    assert_eq!(r.sink.find("typing-sound", "native.output-error").len(), 1);
    assert_eq!(r.backend.opens(), 1);
    // 書いた行のどこにも、機器の名前やパスのような文字列はない（キーは数値と、種類の名前だけ）。
    for (_, _, _, data) in r.sink.lines.lock().unwrap().iter() {
        for (k, v) in data {
            assert!(v.is_number() || v.is_null() || matches!(k.as_str(), "reason" | "error" | "timbre" | "what"), "{k}={v}");
        }
    }
}

#[test]
fn the_summary_has_the_handoff_the_mix_start_and_the_os_latency() {
    let mut r = rig(constant_rng(0.5));
    r.load_constant(Timbre::Keyboard, 4800, OUT_RATE);
    for n in 0..20u64 {
        let mut request = r.req(n * 40, Kind::Key, Volume::Medium, Timbre::Keyboard);
        request.handoff_ms = Some(0.5 + n as f64 * 0.1);
        request.received = Instant::now();
        r.engine.key(request);
        std::thread::sleep(Duration::from_millis(1));
        r.backend.render(480);
    }
    // 1 分たつまでは、まとめを書かない。
    r.engine.tick(r.base + Duration::from_secs(30));
    assert!(r.sink.find("perf", "sound.native.handoff").is_empty());
    r.engine.tick(r.base + Duration::from_secs(61));
    let handoff = r.sink.find("perf", "sound.native.handoff");
    assert_eq!(handoff.len(), 1);
    assert!(handoff[0]["count"].as_u64().unwrap() >= 1, "{:?}", handoff[0]);
    assert!(handoff[0]["max_ms"].as_f64().unwrap() >= 0.5 && handoff[0]["max_ms"].as_f64().unwrap() <= 2.4);
    let mix = r.sink.find("perf", "sound.native.mix-start");
    assert_eq!(mix.len(), 1);
    assert!(mix[0]["count"].as_u64().unwrap() >= 1);
    // 混ぜ始めるまでは、受け取ってから出力を回すまでの時間（少なくとも、テストで待った 1 ms）。
    assert!(mix[0]["max_ms"].as_f64().unwrap() >= 1.0, "{:?}", mix[0]);
    let os = r.sink.find("perf", "sound.native.os-latency");
    assert_eq!(os.len(), 1);
    // OS の遅れは、偽の出力が 5 ms と知らせた。バケツの上端（最大を超えない）で 5.0。
    assert_eq!(os[0]["max_ms"].as_f64(), Some(5.0));
    assert!(os[0]["p50_ms"].as_f64().unwrap() <= 5.0 && os[0]["p50_ms"].as_f64().unwrap() >= 4.5);
    // 取り出した分は空になる。次の 1 分に何もなければ、書かない。
    r.engine.tick(r.base + Duration::from_secs(130));
    assert_eq!(r.sink.find("perf", "sound.native.handoff").len(), 1);
}

#[test]
fn nothing_is_measured_or_logged_while_logging_is_off() {
    let mut r = rig(constant_rng(0.5));
    r.sink.enabled.store(false, Ordering::SeqCst);
    r.load_constant(Timbre::Keyboard, 4800, OUT_RATE);
    let mut request = r.req(0, Kind::Key, Volume::Medium, Timbre::Keyboard);
    request.handoff_ms = Some(1.0);
    r.engine.key(request);
    r.backend.render(64);
    r.engine.tick(r.base + Duration::from_secs(61));
    assert!(r.sink.lines.lock().unwrap().is_empty());
    assert!(r.stats.handoff.drain().is_none() && r.stats.mix_start.drain().is_none() && r.stats.os_latency.drain().is_none());
}

#[test]
fn the_histogram_reports_bucket_upper_bounds_that_do_not_exceed_the_max() {
    let h = Hist::default();
    assert!(h.drain().is_none());
    for ms in 1..=100 {
        h.record(f64::from(ms));
    }
    h.record(f64::NAN);
    h.record(-1.0);
    let s = h.drain().unwrap();
    assert_eq!(s.count, 100);
    assert_eq!(s.max_ms, 100.0);
    assert_eq!(s.total_ms, 5050.0);
    // バケツの上端は、実際の値より最大で約 10% 大きい。
    assert!((50.0..=56.0).contains(&s.p50_ms), "{}", s.p50_ms);
    assert!((95.0..=100.0).contains(&s.p95_ms), "{}", s.p95_ms);
    assert!(h.drain().is_none(), "drain empties the histogram");
    h.record(0.02);
    let tiny = h.drain().unwrap();
    assert_eq!((tiny.count, tiny.max_ms), (1, 0.0));
}

#[test]
fn handoff_ms_uses_the_wall_clock_and_rejects_bad_values() {
    let now = UNIX_EPOCH + Duration::from_millis(1_000_000);
    assert_eq!(handoff_ms(Some(999_998.5), now), Some(1.5));
    assert_eq!(handoff_ms(Some(1_000_001.0), now), Some(0.0), "a little ahead is clamped to 0");
    assert_eq!(handoff_ms(Some(1_000_100.0), now), None, "far ahead is not a delay");
    assert_eq!(handoff_ms(Some(900_000.0), now), None, "older than a minute");
    assert_eq!(handoff_ms(Some(f64::NAN), now), None);
    assert_eq!(handoff_ms(None, now), None);
}

// ---- 入口 ----

#[test]
fn decode_sounds_checks_the_count_and_the_size() {
    use base64::{engine::general_purpose::STANDARD, Engine as _};
    let one = STANDARD.encode(constant(100, OUT_RATE));
    assert_eq!(decode_sounds(&[one.clone()]).unwrap().len(), 1);
    assert!(decode_sounds(&[]).is_err());
    assert!(decode_sounds(&vec![one.clone(); MAX_SOUNDS_PER_LOAD + 1]).is_err());
    assert!(decode_sounds(&["!!!".to_string()]).is_err());
    assert!(decode_sounds(&["A".repeat(MAX_SOUND_BASE64_CHARS + 4)]).is_err());
}

// ---- 本体の状態（スレッドの作り直しを含む） ----

/// 本体の状態を、偽の出力とログで作る。作り直しのたびに、同じ偽の出力を使う。
fn shared_with(backend: &MemoryBackend, sink: &Arc<VecSink>) -> super::Shared {
    let backend = backend.clone();
    super::Shared::with_backend(sink.clone(), Arc::new(move || Box::new(backend.clone())))
}

fn wait_until(what: &str, mut ok: impl FnMut() -> bool) {
    for _ in 0..500 {
        if ok() {
            return;
        }
        std::thread::sleep(Duration::from_millis(10));
    }
    panic!("timed out: {what}");
}

#[test]
fn a_key_without_loaded_sounds_fails_without_starting_the_thread() {
    // 素材を渡す前（設定がオフ）の鳴らす要求は失敗を返す。スレッドも出力の機器も作らない。
    let sound = TypingSound::new(LogState::default());
    let result = sound.key(Kind::Key, Volume::Medium, Timbre::Keyboard, None, Instant::now());
    assert!(result.is_err());
    assert!(sound.release().is_ok(), "release without a thread is a no-op");
    assert!(sound.lock().tx.is_none());
    assert!(sound.stats().handoff.drain().is_none());
}

#[test]
fn the_thread_processes_load_key_and_release_in_order() {
    let backend = MemoryBackend::new();
    let sink = Arc::new(VecSink::default());
    let shared = shared_with(&backend, &sink);
    let loaded = shared.load(Timbre::Keyboard, vec![constant(4800, OUT_RATE)]).unwrap();
    assert_eq!(loaded, LoadOutcome { ok: 1, failed: 0 });
    assert_eq!(backend.opens(), 0, "loading does not open the output");
    assert_eq!(shared.key(Kind::Key, Volume::High, Timbre::Keyboard, None, Instant::now()).unwrap(), KeyDispatch::Sent);
    wait_until("the output opens", || backend.opens() == 1);
    shared.release().unwrap();
    wait_until("the output closes", || backend.closes() == 1);
    // オフにしたあとは、素材がない。
    assert!(shared.key(Kind::Key, Volume::High, Timbre::Keyboard, None, Instant::now()).is_err());
}

/// 次に open が呼ばれたとき、パニックする出力（音のスレッドが止まる原因の代わり）。
struct PanicOnce {
    inner: MemoryBackend,
    armed: Arc<AtomicBool>,
}

impl OutputBackend for PanicOnce {
    fn open(&mut self, mixer: Mixer, signals: Arc<Signals>) -> Result<OpenedOutput, OpenError> {
        if self.armed.swap(false, Ordering::SeqCst) {
            panic!("the output panicked");
        }
        self.inner.open(mixer, signals)
    }
}

#[test]
fn a_thread_that_stopped_is_recreated_at_the_next_opening_and_gets_the_sounds_again() {
    let backend = MemoryBackend::new();
    let sink = Arc::new(VecSink::default());
    sink.enabled.store(true, Ordering::SeqCst);
    let armed = Arc::new(AtomicBool::new(false));
    let shared = {
        let (backend, armed) = (backend.clone(), armed.clone());
        super::Shared::with_backend(sink.clone(), Arc::new(move || Box::new(PanicOnce { inner: backend.clone(), armed: armed.clone() })))
    };
    let base = Instant::now();
    let at = |ms: u64| base + Duration::from_millis(ms);
    let key = |ms: u64| shared.key(Kind::Key, Volume::High, Timbre::Keyboard, None, at(ms)).unwrap();
    shared.load(Timbre::Keyboard, vec![constant(4800, OUT_RATE)]).unwrap();
    // 最初の出力を開くところでパニックして、スレッドが止まる。
    armed.store(true, Ordering::SeqCst);
    assert_eq!(key(0), KeyDispatch::Sent);
    wait_until("the thread has ended", || shared.lock().exited.as_ref().is_some_and(|f| f.load(Ordering::SeqCst)));
    assert_eq!(backend.opens(), 0);
    // 次のキーで止まったことに気づく（失敗の始まりを 1 度だけ書く）。間をあけている間は、作り直さず、鳴らさない。
    assert_eq!(key(100), KeyDispatch::Waiting);
    assert_eq!(key(900), KeyDispatch::Waiting);
    assert_eq!(sink.find("typing-sound", "native.thread-stopped").len(), 1);
    assert_eq!(backend.opens(), 0);
    // 間（1 秒）があいたあとのキーで、スレッドを作り直し、持っている素材を渡し直して、そのキーが鳴る。
    assert_eq!(key(1100), KeyDispatch::Sent);
    wait_until("the output opens in the new thread", || backend.opens() == 1);
    wait_until("the trigger key is mixed", || backend.render(8).iter().all(|v| *v != 0.0));
    // 作り直したあとしばらく止まらずにいれば、戻ったと書く（試した回数つき）。
    assert!(sink.find("typing-sound", "native.recovered").is_empty());
    assert_eq!(key(2200), KeyDispatch::Sent);
    let recovered = sink.find("typing-sound", "native.recovered");
    assert_eq!(recovered.len(), 1);
    assert_eq!((recovered[0]["what"].as_str(), recovered[0]["attempts"].as_u64()), (Some("thread"), Some(2)));
    assert_eq!(sink.find("typing-sound", "native.thread-stopped").len(), 1);
}

#[test]
fn a_load_while_the_thread_is_down_is_kept_and_handed_over_when_it_is_recreated() {
    let backend = MemoryBackend::new();
    let sink = Arc::new(VecSink::default());
    let armed = Arc::new(AtomicBool::new(false));
    let shared = {
        let (backend, armed) = (backend.clone(), armed.clone());
        super::Shared::with_backend(sink.clone(), Arc::new(move || Box::new(PanicOnce { inner: backend.clone(), armed: armed.clone() })))
    };
    shared.load(Timbre::Keyboard, vec![constant(4800, OUT_RATE)]).unwrap();
    armed.store(true, Ordering::SeqCst);
    let base = Instant::now();
    shared.key(Kind::Key, Volume::High, Timbre::Keyboard, None, base).unwrap();
    wait_until("the thread has ended", || shared.lock().exited.as_ref().is_some_and(|f| f.load(Ordering::SeqCst)));
    // スレッドが止まっている間に、別の音色の素材を渡す。受け取って、Ok を返す（読めた数は 0 = あとで渡し直す）。
    {
        let mut inner = shared.lock();
        shared.notice_exit(&mut inner, base + Duration::from_millis(10));
    }
    let outcome = shared.load(Timbre::Typewriter, vec![constant(4800, OUT_RATE)]).unwrap();
    assert_eq!(outcome, LoadOutcome { ok: 0, failed: 0 });
    // 作り直したスレッドで、どちらの音色も鳴る。
    let later = base + Duration::from_millis(1100);
    assert_eq!(shared.key(Kind::Key, Volume::High, Timbre::Typewriter, None, later).unwrap(), KeyDispatch::Sent);
    wait_until("the typewriter key opens the output", || backend.opens() == 1);
    wait_until("it is mixed", || backend.render(8).iter().any(|v| *v != 0.0));
    assert_eq!(shared.key(Kind::Key, Volume::High, Timbre::Keyboard, None, later + Duration::from_millis(100)).unwrap(), KeyDispatch::Sent);
    // 設定がオフになると、持っていた素材も捨てる。
    shared.release().unwrap();
    assert!(shared.key(Kind::Key, Volume::High, Timbre::Typewriter, None, later + Duration::from_millis(200)).is_err());
}

#[test]
fn an_unreadable_sound_is_an_error_and_is_not_kept() {
    let backend = MemoryBackend::new();
    let sink = Arc::new(VecSink::default());
    let shared = shared_with(&backend, &sink);
    assert!(shared.load(Timbre::Keyboard, vec![b"not a wav".to_vec()]).is_err());
    assert!(shared.key(Kind::Key, Volume::High, Timbre::Keyboard, None, Instant::now()).is_err());
}
