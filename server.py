"""
Real-Time Phonetic Error Detector — Backend Server
===================================================
Flask server that:
  1. Accepts recorded audio + target sentence
  2. Looks up target phonemes via CMUdict (ARPAbet)
  3. Runs Wav2Vec2 ASR to get spoken text
  4. Converts spoken text → ARPAbet phonemes via CMUdict
  5. Aligns and compares target vs spoken phoneme sequences
  6. Returns JSON with per-phoneme match/mismatch results
"""

import os
import re
import tempfile
import warnings
import subprocess
import numpy as np
from flask import Flask, request, jsonify
from flask_cors import CORS

import torch
import torchaudio
from transformers import Wav2Vec2ForCTC, Wav2Vec2Processor
import nltk
from nltk.corpus import cmudict
import librosa

# ─── Suppress noisy warnings ───
warnings.filterwarnings("ignore", category=FutureWarning)
warnings.filterwarnings("ignore", category=UserWarning)

# ═══════════════════════════════════════════════════
# App Setup
# ═══════════════════════════════════════════════════
app = Flask(__name__)
CORS(app)

# ═══════════════════════════════════════════════════
# Load CMUdict
# ═══════════════════════════════════════════════════
print("[1/3] Loading CMUdict...")
try:
    cmu = cmudict.dict()
except LookupError:
    nltk.download('cmudict', quiet=True)
    cmu = cmudict.dict()
print(f"       CMUdict loaded — {len(cmu):,} words")


# ═══════════════════════════════════════════════════
# Load Wav2Vec2 ASR Model (text output — no phonemizer needed)
# ═══════════════════════════════════════════════════
MODEL_ID = "facebook/wav2vec2-base-960h"

print(f"[2/3] Loading Wav2Vec2 model: {MODEL_ID}")
print("       (this may take a minute on first run...)")

processor = Wav2Vec2Processor.from_pretrained(MODEL_ID)
model = Wav2Vec2ForCTC.from_pretrained(MODEL_ID)
model.eval()

device = "cuda" if torch.cuda.is_available() else "cpu"
model = model.to(device)
print(f"       Model loaded on {device.upper()}")


# ═══════════════════════════════════════════════════
# CMUdict Lookup Helpers
# ═══════════════════════════════════════════════════
def strip_stress(phoneme):
    """Remove stress digits from ARPAbet phoneme (e.g. 'AH0' → 'AH')."""
    return re.sub(r'\d+$', '', phoneme)


def get_phonemes_for_sentence(sentence):
    """
    Look up each word in CMUdict and return a structured list:
    [{ word: str, phonemes: [str] }, ...]
    Phonemes are stress-stripped ARPAbet.
    """
    words = re.findall(r"[a-zA-Z']+", sentence)
    result = []
    for word in words:
        key = word.lower()
        if key in cmu:
            phonemes = [strip_stress(p) for p in cmu[key][0]]
        else:
            # Fallback: treat each letter as its own phoneme
            phonemes = [letter.upper() for letter in key]
        result.append({'word': word, 'phonemes': phonemes})
    return result


def get_flat_phonemes(word_phoneme_list):
    """Flatten word-based phoneme list into a single phoneme sequence."""
    flat = []
    for entry in word_phoneme_list:
        flat.extend(entry['phonemes'])
    return flat


# ═══════════════════════════════════════════════════
# Audio Conversion (webm → wav via ffmpeg if needed)
# ═══════════════════════════════════════════════════
def convert_to_wav(input_path):
    """
    Convert audio to 16kHz mono WAV using ffmpeg.
    Returns the path to the converted file.
    """
    output_path = input_path.replace('.webm', '.wav')
    if output_path == input_path:
        output_path = input_path + '.converted.wav'

    try:
        subprocess.run(
            [
                'ffmpeg', '-y', '-i', input_path,
                '-ar', '16000', '-ac', '1', '-f', 'wav', output_path
            ],
            check=True,
            capture_output=True,
            timeout=30
        )
        return output_path
    except (subprocess.CalledProcessError, FileNotFoundError) as e:
        print(f"       ffmpeg conversion failed: {e}")
        # Try loading directly with torchaudio as fallback
        return input_path


# ═══════════════════════════════════════════════════
# Wav2Vec2 Speech-to-Text Inference
# ═══════════════════════════════════════════════════
def recognize_speech(audio_path):
    """
    Run Wav2Vec2 ASR on an audio file.
    Returns the recognized text string.
    """
    # Load and resample to 16kHz
    waveform, sr = torchaudio.load(audio_path)

    if waveform.shape[0] > 1:
        waveform = waveform.mean(dim=0, keepdim=True)

    if sr != 16000:
        resampler = torchaudio.transforms.Resample(orig_freq=sr, new_freq=16000)
        waveform = resampler(waveform)

    # Run model
    input_values = processor(
        waveform.squeeze().numpy(),
        sampling_rate=16000,
        return_tensors="pt"
    ).input_values.to(device)

    with torch.no_grad():
        logits = model(input_values).logits

    predicted_ids = torch.argmax(logits, dim=-1)
    transcription = processor.batch_decode(predicted_ids)[0]

    return transcription.strip()


# ═══════════════════════════════════════════════════
# Needleman-Wunsch Alignment
# ═══════════════════════════════════════════════════
def align_phonemes(target, spoken):
    """
    Align two phoneme sequences using Needleman-Wunsch.
    Returns list of (target_phoneme|None, spoken_phoneme|None) tuples.
    """
    n, m = len(target), len(spoken)
    MATCH_SCORE = 2
    MISMATCH_SCORE = -1
    GAP_PENALTY = -2

    # Build score matrix
    score = [[0] * (m + 1) for _ in range(n + 1)]
    for i in range(1, n + 1):
        score[i][0] = i * GAP_PENALTY
    for j in range(1, m + 1):
        score[0][j] = j * GAP_PENALTY

    for i in range(1, n + 1):
        for j in range(1, m + 1):
            match = score[i-1][j-1] + (MATCH_SCORE if target[i-1] == spoken[j-1] else MISMATCH_SCORE)
            delete = score[i-1][j] + GAP_PENALTY
            insert = score[i][j-1] + GAP_PENALTY
            score[i][j] = max(match, delete, insert)

    # Traceback
    aligned = []
    i, j = n, m
    while i > 0 or j > 0:
        if i > 0 and j > 0 and score[i][j] == score[i-1][j-1] + (MATCH_SCORE if target[i-1] == spoken[j-1] else MISMATCH_SCORE):
            aligned.append((target[i-1], spoken[j-1]))
            i -= 1
            j -= 1
        elif i > 0 and score[i][j] == score[i-1][j] + GAP_PENALTY:
            aligned.append((target[i-1], None))  # deletion
            i -= 1
        else:
            aligned.append((None, spoken[j-1]))  # insertion
            j -= 1

    aligned.reverse()
    return aligned


# ═══════════════════════════════════════════════════
# Proxy GOP (Goodness of Pronunciation) Scoring
# ═══════════════════════════════════════════════════
def calculate_gop_score(audio_path, acoustic_accuracy):
    """
    Calculate a proxy Goodness of Pronunciation (GOP) score.
    True GOP requires forced-alignment frame-level log likelihoods.
    Since we use a global ASR, we combine phonetic alignment accuracy
    with librosa acoustic clarity metrics to build a proxy score out of 100.
    """
    try:
        # Load audio with librosa
        y, sr = librosa.load(audio_path, sr=16000, mono=True)
        
        # 1. Phonetic Accuracy forms the baseline (weighted 70%)
        # Convert 0-100 accuracy to 0-70 contribution
        baseline = acoustic_accuracy * 0.70

        # 2. Acoustic Clarity metrics (weighted 30%)
        #   a) RMS Energy (speaking volume / confidence)
        rms = librosa.feature.rms(y=y)[0]
        rms_mean = float(np.mean(rms))
        
        #   b) Zero Crossing Rate (articulation clarity, higher for fricatives/plosives)
        zcr = librosa.feature.zero_crossing_rate(y)[0]
        zcr_mean = float(np.mean(zcr))
        
        # Normalize and scoring logic
        # - Decent speech RMS is usually > 0.02
        vol_score = min(20, (rms_mean / 0.05) * 20)
        
        # - Decent ZCR for varied speech is usually > 0.05
        art_score = min(10, (zcr_mean / 0.1) * 10)
        
        # Total score
        gop_raw = baseline + vol_score + art_score
        
        # Cap at 100%
        return round(min(100.0, gop_raw), 1)

    except Exception as e:
        print(f"       GOP Calculation error: {e}")
        return acoustic_accuracy  # fallback to just accuracy


# ═══════════════════════════════════════════════════
# Build Final Results
# ═══════════════════════════════════════════════════
def build_results(target_words, aligned_pairs):
    """
    Map aligned pairs back onto words and produce a structured result.
    """
    # Flatten target phonemes with word indices
    flat_target = []
    for wi, word_entry in enumerate(target_words):
        for ph in word_entry['phonemes']:
            flat_target.append((ph, wi))

    results = []
    target_idx = 0

    for pair_target, pair_spoken in aligned_pairs:
        if pair_target is not None and target_idx < len(flat_target):
            _, word_idx = flat_target[target_idx]
            word = target_words[word_idx]['word']
            match = pair_spoken is not None and pair_target == pair_spoken
            results.append({
                'word': word,
                'target': pair_target,
                'spoken': pair_spoken if pair_spoken else '—',
                'match': match,
            })
            target_idx += 1
        else:
            # Insertion in spoken — extra phoneme not in target
            results.append({
                'word': '(extra)',
                'target': '—',
                'spoken': pair_spoken if pair_spoken else '—',
                'match': False,
            })

    return results


# ═══════════════════════════════════════════════════
# API Endpoint
# ═══════════════════════════════════════════════════
@app.route('/api/analyze', methods=['POST'])
def analyze():
    """Accept audio + target sentence, return phoneme comparison."""
    if 'audio' not in request.files:
        return jsonify({'error': 'No audio file provided'}), 400

    target_sentence = request.form.get('target_sentence', '')
    if not target_sentence.strip():
        return jsonify({'error': 'No target sentence provided'}), 400

    audio_file = request.files['audio']

    # Save to temp file
    suffix = '.webm' if 'webm' in (audio_file.content_type or '') else '.wav'
    tmp = tempfile.NamedTemporaryFile(suffix=suffix, delete=False)
    converted_path = None

    try:
        audio_file.save(tmp.name)
        tmp.close()

        # Convert to WAV if needed
        audio_path = tmp.name
        if suffix == '.webm':
            converted_path = convert_to_wav(tmp.name)
            audio_path = converted_path

        # Step 1: Get target phonemes from CMUdict
        target_words = get_phonemes_for_sentence(target_sentence)
        flat_target = get_flat_phonemes(target_words)

        # Step 2: Recognize spoken text via Wav2Vec2
        spoken_text = recognize_speech(audio_path)
        print(f"       Recognized text: \"{spoken_text}\"")

        # Step 3: Convert spoken text → phonemes via CMUdict
        spoken_words = get_phonemes_for_sentence(spoken_text)
        flat_spoken = get_flat_phonemes(spoken_words)

        # Step 4: Align target and spoken phonemes
        aligned = align_phonemes(flat_target, flat_spoken)

        # Step 5: Build results
        phoneme_results = build_results(target_words, aligned)

        # Stats
        total = len([r for r in phoneme_results if r['target'] != '—'])
        matches = len([r for r in phoneme_results if r['match']])
        accuracy = round((matches / total * 100) if total > 0 else 0, 1)

        # Step 6: Calculate Proxy GOP Score
        gop_score = calculate_gop_score(audio_path, accuracy)

        return jsonify({
            'success': True,
            'target_sentence': target_sentence,
            'spoken_text': spoken_text,
            'phonemes': phoneme_results,
            'stats': {
                'total': total,
                'matches': matches,
                'errors': total - matches,
                'accuracy': accuracy,
                'gop_score': gop_score,
            }
        })

    except Exception as e:
        import traceback
        traceback.print_exc()
        return jsonify({'error': str(e)}), 500

    finally:
        # Clean up temp files
        try:
            os.unlink(tmp.name)
        except OSError:
            pass
        if converted_path and converted_path != tmp.name:
            try:
                os.unlink(converted_path)
            except OSError:
                pass


# ═══════════════════════════════════════════════════
# Dictionary Lookup Endpoint
# ═══════════════════════════════════════════════════
@app.route('/api/dictionary', methods=['GET'])
def dictionary_lookup():
    """Return the ARPAbet phonemes for a single word."""
    word = request.args.get('word', '').strip()
    if not word:
        return jsonify({'error': 'No word provided'}), 400
    
    # Use existing helper to get phonemes
    word_results = get_phonemes_for_sentence(word)
    if not word_results:
        return jsonify({'word': word, 'phonemes': []})
        
    phonemes = word_results[0]['phonemes']
    return jsonify({
        'word': word_results[0]['word'],
        'phonemes': phonemes
    })





# ═══════════════════════════════════════════════════
# Health check
# ═══════════════════════════════════════════════════
@app.route('/api/health', methods=['GET'])
def health():
    return jsonify({'status': 'ok', 'device': device})


# ═══════════════════════════════════════════════════
# Run
# ═══════════════════════════════════════════════════
if __name__ == '__main__':
    print("[3/3] Server starting on http://localhost:5000")
    print("       Ready to accept recordings!\n")
    app.run(host='0.0.0.0', port=5000, debug=False)
