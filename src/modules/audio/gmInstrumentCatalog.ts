export enum InstrumentFamily {
  Piano = 'Piano',
  ChromaticPercussion = 'Chromatic Percussion',
  Organ = 'Organ',
  Guitar = 'Guitar',
  Bass = 'Bass',
  Strings = 'Strings',
  Ensemble = 'Ensemble',
  Brass = 'Brass',
  Reed = 'Reed',
  Pipe = 'Pipe',
  SynthLead = 'Synth Lead',
  SynthPad = 'Synth Pad',
  SynthEffects = 'Synth Effects',
  Ethnic = 'Ethnic',
  Percussive = 'Percussive',
  SoundEffects = 'Sound Effects',
}

export enum InstrumentDisplayFamily {
  Piano = 'Piano',
  ChromaticPercussion = 'Chromatic Percussion',
  Organ = 'Organ',
  Guitar = 'Guitar',
  Bass = 'Bass',
  Strings = 'Strings',
  Ensemble = 'Ensemble',
  Brass = 'Brass',
  Reed = 'Reed',
  Pipe = 'Pipe',
  Vocal = 'Vocal',
  SynthLead = 'Synth Lead',
  SynthPad = 'Synth Pad',
  SynthEffects = 'Synth Effects',
  Ethnic = 'Ethnic',
  Percussion = 'Percussion',
  SoundEffects = 'Sound Effects',
}

export enum InstrumentVisualFamily {
  Keys = 'keys',
  OrganKeys = 'organ-keys',
  Guitar = 'guitar',
  Strings = 'strings',
  Harp = 'harp',
  Ensemble = 'ensemble',
  Brass = 'brass',
  Reed = 'reed',
  Pipe = 'pipe',
  Vocal = 'vocal',
  Percussion = 'percussion',
  SynthLead = 'synth-lead',
  SynthPad = 'synth-pad',
  SynthEffects = 'synth-effects',
  Ethnic = 'ethnic',
  SoundEffects = 'sound-effects',
  Accordion = 'accordion',
}



export interface InstrumentOption {
  program: number
  name: string
  family: InstrumentFamily
  displayFamily: InstrumentDisplayFamily
  visualFamily: InstrumentVisualFamily
}

export interface InstrumentGroup {
  family: string
  items: InstrumentOption[]
}

export const DEFAULT_INSTRUMENT_PROGRAM = 0

// Danh sách nhạc cụ đầy đủ để bạn tự sửa trực tiếp family / displayFamily / visualFamily / emoji.
export const GM_INSTRUMENTS: InstrumentOption[] = [
  { program: 0, name: 'Acoustic Grand Piano', family: InstrumentFamily.Piano, displayFamily: InstrumentDisplayFamily.Piano, visualFamily: InstrumentVisualFamily.Keys },
  { program: 1, name: 'Bright Acoustic Piano', family: InstrumentFamily.Piano, displayFamily: InstrumentDisplayFamily.Piano, visualFamily: InstrumentVisualFamily.Keys },
  { program: 2, name: 'Electric Grand Piano', family: InstrumentFamily.Piano, displayFamily: InstrumentDisplayFamily.Piano, visualFamily: InstrumentVisualFamily.Keys },
  { program: 3, name: 'Honky-Tonk Piano', family: InstrumentFamily.Piano, displayFamily: InstrumentDisplayFamily.Piano, visualFamily: InstrumentVisualFamily.Keys },
  { program: 4, name: 'Electric Piano 1', family: InstrumentFamily.Piano, displayFamily: InstrumentDisplayFamily.Piano, visualFamily: InstrumentVisualFamily.Keys },
  { program: 5, name: 'Electric Piano 2', family: InstrumentFamily.Piano, displayFamily: InstrumentDisplayFamily.Piano, visualFamily: InstrumentVisualFamily.Keys },
  { program: 6, name: 'Harpsichord', family: InstrumentFamily.Piano, displayFamily: InstrumentDisplayFamily.Piano, visualFamily: InstrumentVisualFamily.Keys },
  { program: 7, name: 'Clavi', family: InstrumentFamily.Piano, displayFamily: InstrumentDisplayFamily.Piano, visualFamily: InstrumentVisualFamily.Keys },
  { program: 8, name: 'Celesta', family: InstrumentFamily.ChromaticPercussion, displayFamily: InstrumentDisplayFamily.ChromaticPercussion, visualFamily: InstrumentVisualFamily.Percussion },
  { program: 9, name: 'Glockenspiel', family: InstrumentFamily.ChromaticPercussion, displayFamily: InstrumentDisplayFamily.ChromaticPercussion, visualFamily: InstrumentVisualFamily.Percussion },
  { program: 10, name: 'Music Box', family: InstrumentFamily.ChromaticPercussion, displayFamily: InstrumentDisplayFamily.ChromaticPercussion, visualFamily: InstrumentVisualFamily.Percussion },
  { program: 11, name: 'Vibraphone', family: InstrumentFamily.ChromaticPercussion, displayFamily: InstrumentDisplayFamily.ChromaticPercussion, visualFamily: InstrumentVisualFamily.Percussion },
  { program: 12, name: 'Marimba', family: InstrumentFamily.ChromaticPercussion, displayFamily: InstrumentDisplayFamily.ChromaticPercussion, visualFamily: InstrumentVisualFamily.Percussion },
  { program: 13, name: 'Xylophone', family: InstrumentFamily.ChromaticPercussion, displayFamily: InstrumentDisplayFamily.ChromaticPercussion, visualFamily: InstrumentVisualFamily.Percussion },
  { program: 14, name: 'Tubular Bells', family: InstrumentFamily.ChromaticPercussion, displayFamily: InstrumentDisplayFamily.ChromaticPercussion, visualFamily: InstrumentVisualFamily.Percussion },
  { program: 15, name: 'Dulcimer', family: InstrumentFamily.ChromaticPercussion, displayFamily: InstrumentDisplayFamily.ChromaticPercussion, visualFamily: InstrumentVisualFamily.Percussion },
  { program: 16, name: 'Drawbar Organ', family: InstrumentFamily.Organ, displayFamily: InstrumentDisplayFamily.Organ, visualFamily: InstrumentVisualFamily.OrganKeys },
  { program: 17, name: 'Percussive Organ', family: InstrumentFamily.Organ, displayFamily: InstrumentDisplayFamily.Organ, visualFamily: InstrumentVisualFamily.OrganKeys },
  { program: 18, name: 'Rock Organ', family: InstrumentFamily.Organ, displayFamily: InstrumentDisplayFamily.Organ, visualFamily: InstrumentVisualFamily.OrganKeys },
  { program: 19, name: 'Church Organ', family: InstrumentFamily.Organ, displayFamily: InstrumentDisplayFamily.Organ, visualFamily: InstrumentVisualFamily.OrganKeys },
  { program: 20, name: 'Reed Organ', family: InstrumentFamily.Organ, displayFamily: InstrumentDisplayFamily.Organ, visualFamily: InstrumentVisualFamily.OrganKeys },
  { program: 21, name: 'Accordion', family: InstrumentFamily.Organ, displayFamily: InstrumentDisplayFamily.Organ, visualFamily: InstrumentVisualFamily.Accordion },
  { program: 22, name: 'Harmonica', family: InstrumentFamily.Organ, displayFamily: InstrumentDisplayFamily.Reed, visualFamily: InstrumentVisualFamily.Reed },
  { program: 23, name: 'Tango Accordion', family: InstrumentFamily.Organ, displayFamily: InstrumentDisplayFamily.Organ, visualFamily: InstrumentVisualFamily.Accordion },
  { program: 24, name: 'Acoustic Guitar (Nylon)', family: InstrumentFamily.Guitar, displayFamily: InstrumentDisplayFamily.Guitar, visualFamily: InstrumentVisualFamily.Guitar },
  { program: 25, name: 'Acoustic Guitar (Steel)', family: InstrumentFamily.Guitar, displayFamily: InstrumentDisplayFamily.Guitar, visualFamily: InstrumentVisualFamily.Guitar },
  { program: 26, name: 'Electric Guitar (Jazz)', family: InstrumentFamily.Guitar, displayFamily: InstrumentDisplayFamily.Guitar, visualFamily: InstrumentVisualFamily.Guitar },
  { program: 27, name: 'Electric Guitar (Clean)', family: InstrumentFamily.Guitar, displayFamily: InstrumentDisplayFamily.Guitar, visualFamily: InstrumentVisualFamily.Guitar },
  { program: 28, name: 'Electric Guitar (Muted)', family: InstrumentFamily.Guitar, displayFamily: InstrumentDisplayFamily.Guitar, visualFamily: InstrumentVisualFamily.Guitar },
  { program: 29, name: 'Overdriven Guitar', family: InstrumentFamily.Guitar, displayFamily: InstrumentDisplayFamily.Guitar, visualFamily: InstrumentVisualFamily.Guitar },
  { program: 30, name: 'Distortion Guitar', family: InstrumentFamily.Guitar, displayFamily: InstrumentDisplayFamily.Guitar, visualFamily: InstrumentVisualFamily.Guitar },
  { program: 31, name: 'Guitar Harmonics', family: InstrumentFamily.Guitar, displayFamily: InstrumentDisplayFamily.Guitar, visualFamily: InstrumentVisualFamily.Guitar },
  { program: 32, name: 'Acoustic Bass', family: InstrumentFamily.Bass, displayFamily: InstrumentDisplayFamily.Bass, visualFamily: InstrumentVisualFamily.Guitar },
  { program: 33, name: 'Electric Bass (Finger)', family: InstrumentFamily.Bass, displayFamily: InstrumentDisplayFamily.Bass, visualFamily: InstrumentVisualFamily.Guitar },
  { program: 34, name: 'Electric Bass (Pick)', family: InstrumentFamily.Bass, displayFamily: InstrumentDisplayFamily.Bass, visualFamily: InstrumentVisualFamily.Guitar },
  { program: 35, name: 'Fretless Bass', family: InstrumentFamily.Bass, displayFamily: InstrumentDisplayFamily.Bass, visualFamily: InstrumentVisualFamily.Guitar },
  { program: 36, name: 'Slap Bass 1', family: InstrumentFamily.Bass, displayFamily: InstrumentDisplayFamily.Bass, visualFamily: InstrumentVisualFamily.Guitar },
  { program: 37, name: 'Slap Bass 2', family: InstrumentFamily.Bass, displayFamily: InstrumentDisplayFamily.Bass, visualFamily: InstrumentVisualFamily.Guitar },
  { program: 38, name: 'Synth Bass 1', family: InstrumentFamily.Bass, displayFamily: InstrumentDisplayFamily.Bass, visualFamily: InstrumentVisualFamily.Guitar },
  { program: 39, name: 'Synth Bass 2', family: InstrumentFamily.Bass, displayFamily: InstrumentDisplayFamily.Bass, visualFamily: InstrumentVisualFamily.Guitar },
  { program: 40, name: 'Violin', family: InstrumentFamily.Strings, displayFamily: InstrumentDisplayFamily.Strings, visualFamily: InstrumentVisualFamily.Strings },
  { program: 41, name: 'Viola', family: InstrumentFamily.Strings, displayFamily: InstrumentDisplayFamily.Strings, visualFamily: InstrumentVisualFamily.Strings },
  { program: 42, name: 'Cello', family: InstrumentFamily.Strings, displayFamily: InstrumentDisplayFamily.Strings, visualFamily: InstrumentVisualFamily.Strings },
  { program: 43, name: 'Contrabass', family: InstrumentFamily.Strings, displayFamily: InstrumentDisplayFamily.Strings, visualFamily: InstrumentVisualFamily.Strings },
  { program: 44, name: 'Tremolo Strings', family: InstrumentFamily.Strings, displayFamily: InstrumentDisplayFamily.Strings, visualFamily: InstrumentVisualFamily.Strings },
  { program: 45, name: 'Pizzicato Strings', family: InstrumentFamily.Strings, displayFamily: InstrumentDisplayFamily.Strings, visualFamily: InstrumentVisualFamily.Strings },
  { program: 46, name: 'Orchestral Harp', family: InstrumentFamily.Strings, displayFamily: InstrumentDisplayFamily.Strings, visualFamily: InstrumentVisualFamily.Harp },
  { program: 47, name: 'Timpani', family: InstrumentFamily.Strings, displayFamily: InstrumentDisplayFamily.Percussion, visualFamily: InstrumentVisualFamily.Percussion },
  { program: 48, name: 'String Ensemble 1', family: InstrumentFamily.Ensemble, displayFamily: InstrumentDisplayFamily.Ensemble, visualFamily: InstrumentVisualFamily.Ensemble },
  { program: 49, name: 'String Ensemble 2', family: InstrumentFamily.Ensemble, displayFamily: InstrumentDisplayFamily.Ensemble, visualFamily: InstrumentVisualFamily.Ensemble },
  { program: 50, name: 'Synthstrings 1', family: InstrumentFamily.Ensemble, displayFamily: InstrumentDisplayFamily.Ensemble, visualFamily: InstrumentVisualFamily.Ensemble },
  { program: 51, name: 'Synthstrings 2', family: InstrumentFamily.Ensemble, displayFamily: InstrumentDisplayFamily.Ensemble, visualFamily: InstrumentVisualFamily.Ensemble },
  { program: 52, name: 'Choir Aahs', family: InstrumentFamily.Ensemble, displayFamily: InstrumentDisplayFamily.Ensemble, visualFamily: InstrumentVisualFamily.Vocal },
  { program: 53, name: 'Voice Oohs', family: InstrumentFamily.Ensemble, displayFamily: InstrumentDisplayFamily.Ensemble, visualFamily: InstrumentVisualFamily.Vocal },
  { program: 54, name: 'Synth Voice', family: InstrumentFamily.Ensemble, displayFamily: InstrumentDisplayFamily.Ensemble, visualFamily: InstrumentVisualFamily.Vocal },
  { program: 55, name: 'Orchestra Hit', family: InstrumentFamily.Ensemble, displayFamily: InstrumentDisplayFamily.Ensemble, visualFamily: InstrumentVisualFamily.Ensemble },
  { program: 56, name: 'Trumpet', family: InstrumentFamily.Brass, displayFamily: InstrumentDisplayFamily.Brass, visualFamily: InstrumentVisualFamily.Brass },
  { program: 57, name: 'Trombone', family: InstrumentFamily.Brass, displayFamily: InstrumentDisplayFamily.Brass, visualFamily: InstrumentVisualFamily.Brass },
  { program: 58, name: 'Tuba', family: InstrumentFamily.Brass, displayFamily: InstrumentDisplayFamily.Brass, visualFamily: InstrumentVisualFamily.Brass },
  { program: 59, name: 'Muted Trumpet', family: InstrumentFamily.Brass, displayFamily: InstrumentDisplayFamily.Brass, visualFamily: InstrumentVisualFamily.Brass },
  { program: 60, name: 'French Horn', family: InstrumentFamily.Brass, displayFamily: InstrumentDisplayFamily.Brass, visualFamily: InstrumentVisualFamily.Brass },
  { program: 61, name: 'Brass Section', family: InstrumentFamily.Brass, displayFamily: InstrumentDisplayFamily.Brass, visualFamily: InstrumentVisualFamily.Brass },
  { program: 62, name: 'Synthbrass 1', family: InstrumentFamily.Brass, displayFamily: InstrumentDisplayFamily.Brass, visualFamily: InstrumentVisualFamily.Brass },
  { program: 63, name: 'Synthbrass 2', family: InstrumentFamily.Brass, displayFamily: InstrumentDisplayFamily.Brass, visualFamily: InstrumentVisualFamily.Brass },
  { program: 64, name: 'Soprano Sax', family: InstrumentFamily.Reed, displayFamily: InstrumentDisplayFamily.Reed, visualFamily: InstrumentVisualFamily.Reed },
  { program: 65, name: 'Alto Sax', family: InstrumentFamily.Reed, displayFamily: InstrumentDisplayFamily.Reed, visualFamily: InstrumentVisualFamily.Reed },
  { program: 66, name: 'Tenor Sax', family: InstrumentFamily.Reed, displayFamily: InstrumentDisplayFamily.Reed, visualFamily: InstrumentVisualFamily.Reed },
  { program: 67, name: 'Baritone Sax', family: InstrumentFamily.Reed, displayFamily: InstrumentDisplayFamily.Reed, visualFamily: InstrumentVisualFamily.Reed },
  { program: 68, name: 'Oboe', family: InstrumentFamily.Reed, displayFamily: InstrumentDisplayFamily.Reed, visualFamily: InstrumentVisualFamily.Reed },
  { program: 69, name: 'English Horn', family: InstrumentFamily.Reed, displayFamily: InstrumentDisplayFamily.Reed, visualFamily: InstrumentVisualFamily.Reed },
  { program: 70, name: 'Bassoon', family: InstrumentFamily.Reed, displayFamily: InstrumentDisplayFamily.Reed, visualFamily: InstrumentVisualFamily.Reed },
  { program: 71, name: 'Clarinet', family: InstrumentFamily.Reed, displayFamily: InstrumentDisplayFamily.Reed, visualFamily: InstrumentVisualFamily.Reed },
  { program: 72, name: 'Piccolo', family: InstrumentFamily.Pipe, displayFamily: InstrumentDisplayFamily.Pipe, visualFamily: InstrumentVisualFamily.Pipe },
  { program: 73, name: 'Flute', family: InstrumentFamily.Pipe, displayFamily: InstrumentDisplayFamily.Pipe, visualFamily: InstrumentVisualFamily.Pipe },
  { program: 74, name: 'Recorder', family: InstrumentFamily.Pipe, displayFamily: InstrumentDisplayFamily.Pipe, visualFamily: InstrumentVisualFamily.Pipe },
  { program: 75, name: 'Pan Flute', family: InstrumentFamily.Pipe, displayFamily: InstrumentDisplayFamily.Pipe, visualFamily: InstrumentVisualFamily.Pipe },
  { program: 76, name: 'Blown Bottle', family: InstrumentFamily.Pipe, displayFamily: InstrumentDisplayFamily.Pipe, visualFamily: InstrumentVisualFamily.Pipe },
  { program: 77, name: 'Shakuhachi', family: InstrumentFamily.Pipe, displayFamily: InstrumentDisplayFamily.Pipe, visualFamily: InstrumentVisualFamily.Pipe },
  { program: 78, name: 'Whistle', family: InstrumentFamily.Pipe, displayFamily: InstrumentDisplayFamily.Pipe, visualFamily: InstrumentVisualFamily.Pipe },
  { program: 79, name: 'Ocarina', family: InstrumentFamily.Pipe, displayFamily: InstrumentDisplayFamily.Pipe, visualFamily: InstrumentVisualFamily.Pipe },
  { program: 80, name: 'Lead 1 (Square)', family: InstrumentFamily.SynthLead, displayFamily: InstrumentDisplayFamily.SynthLead, visualFamily: InstrumentVisualFamily.SynthLead },
  { program: 81, name: 'Lead 2 (Sawtooth)', family: InstrumentFamily.SynthLead, displayFamily: InstrumentDisplayFamily.SynthLead, visualFamily: InstrumentVisualFamily.SynthLead },
  { program: 82, name: 'Lead 3 (Calliope)', family: InstrumentFamily.SynthLead, displayFamily: InstrumentDisplayFamily.SynthLead, visualFamily: InstrumentVisualFamily.SynthLead },
  { program: 83, name: 'Lead 4 (Chiff)', family: InstrumentFamily.SynthLead, displayFamily: InstrumentDisplayFamily.SynthLead, visualFamily: InstrumentVisualFamily.SynthLead },
  { program: 84, name: 'Lead 5 (Charang)', family: InstrumentFamily.SynthLead, displayFamily: InstrumentDisplayFamily.SynthLead, visualFamily: InstrumentVisualFamily.SynthLead },
  { program: 85, name: 'Lead 6 (Voice)', family: InstrumentFamily.SynthLead, displayFamily: InstrumentDisplayFamily.SynthLead, visualFamily: InstrumentVisualFamily.SynthLead },
  { program: 86, name: 'Lead 7 (Fifths)', family: InstrumentFamily.SynthLead, displayFamily: InstrumentDisplayFamily.SynthLead, visualFamily: InstrumentVisualFamily.SynthLead },
  { program: 87, name: 'Lead 8 (Bass + Lead)', family: InstrumentFamily.SynthLead, displayFamily: InstrumentDisplayFamily.SynthLead, visualFamily: InstrumentVisualFamily.SynthLead },
  { program: 88, name: 'Pad 1 (New Age)', family: InstrumentFamily.SynthPad, displayFamily: InstrumentDisplayFamily.SynthPad, visualFamily: InstrumentVisualFamily.SynthPad },
  { program: 89, name: 'Pad 2 (Warm)', family: InstrumentFamily.SynthPad, displayFamily: InstrumentDisplayFamily.SynthPad, visualFamily: InstrumentVisualFamily.SynthPad },
  { program: 90, name: 'Pad 3 (Polysynth)', family: InstrumentFamily.SynthPad, displayFamily: InstrumentDisplayFamily.SynthPad, visualFamily: InstrumentVisualFamily.SynthPad },
  { program: 91, name: 'Pad 4 (Choir)', family: InstrumentFamily.SynthPad, displayFamily: InstrumentDisplayFamily.SynthPad, visualFamily: InstrumentVisualFamily.SynthPad },
  { program: 92, name: 'Pad 5 (Bowed)', family: InstrumentFamily.SynthPad, displayFamily: InstrumentDisplayFamily.SynthPad, visualFamily: InstrumentVisualFamily.SynthPad },
  { program: 93, name: 'Pad 6 (Metallic)', family: InstrumentFamily.SynthPad, displayFamily: InstrumentDisplayFamily.SynthPad, visualFamily: InstrumentVisualFamily.SynthPad },
  { program: 94, name: 'Pad 7 (Halo)', family: InstrumentFamily.SynthPad, displayFamily: InstrumentDisplayFamily.SynthPad, visualFamily: InstrumentVisualFamily.SynthPad },
  { program: 95, name: 'Pad 8 (Sweep)', family: InstrumentFamily.SynthPad, displayFamily: InstrumentDisplayFamily.SynthPad, visualFamily: InstrumentVisualFamily.SynthPad },
  { program: 96, name: 'Fx 1 (Rain)', family: InstrumentFamily.SynthEffects, displayFamily: InstrumentDisplayFamily.SynthEffects, visualFamily: InstrumentVisualFamily.SynthEffects },
  { program: 97, name: 'Fx 2 (Soundtrack)', family: InstrumentFamily.SynthEffects, displayFamily: InstrumentDisplayFamily.SynthEffects, visualFamily: InstrumentVisualFamily.SynthEffects },
  { program: 98, name: 'Fx 3 (Crystal)', family: InstrumentFamily.SynthEffects, displayFamily: InstrumentDisplayFamily.SynthEffects, visualFamily: InstrumentVisualFamily.SynthEffects },
  { program: 99, name: 'Fx 4 (Atmosphere)', family: InstrumentFamily.SynthEffects, displayFamily: InstrumentDisplayFamily.SynthEffects, visualFamily: InstrumentVisualFamily.SynthEffects },
  { program: 100, name: 'Fx 5 (Brightness)', family: InstrumentFamily.SynthEffects, displayFamily: InstrumentDisplayFamily.SynthEffects, visualFamily: InstrumentVisualFamily.SynthEffects },
  { program: 101, name: 'Fx 6 (Goblins)', family: InstrumentFamily.SynthEffects, displayFamily: InstrumentDisplayFamily.SynthEffects, visualFamily: InstrumentVisualFamily.SynthEffects },
  { program: 102, name: 'Fx 7 (Echoes)', family: InstrumentFamily.SynthEffects, displayFamily: InstrumentDisplayFamily.SynthEffects, visualFamily: InstrumentVisualFamily.SynthEffects },
  { program: 103, name: 'Fx 8 (Sci-Fi)', family: InstrumentFamily.SynthEffects, displayFamily: InstrumentDisplayFamily.SynthEffects, visualFamily: InstrumentVisualFamily.SynthEffects },
  { program: 104, name: 'Sitar', family: InstrumentFamily.Ethnic, displayFamily: InstrumentDisplayFamily.Ethnic, visualFamily: InstrumentVisualFamily.Ethnic },
  { program: 105, name: 'Banjo', family: InstrumentFamily.Ethnic, displayFamily: InstrumentDisplayFamily.Ethnic, visualFamily: InstrumentVisualFamily.Guitar },
  { program: 106, name: 'Shamisen', family: InstrumentFamily.Ethnic, displayFamily: InstrumentDisplayFamily.Ethnic, visualFamily: InstrumentVisualFamily.Ethnic },
  { program: 107, name: 'Koto', family: InstrumentFamily.Ethnic, displayFamily: InstrumentDisplayFamily.Ethnic, visualFamily: InstrumentVisualFamily.Ethnic },
  { program: 108, name: 'Kalimba', family: InstrumentFamily.Ethnic, displayFamily: InstrumentDisplayFamily.Ethnic, visualFamily: InstrumentVisualFamily.Ethnic },
  { program: 109, name: 'Bag Pipe', family: InstrumentFamily.Ethnic, displayFamily: InstrumentDisplayFamily.Ethnic, visualFamily: InstrumentVisualFamily.Pipe },
  { program: 110, name: 'Fiddle', family: InstrumentFamily.Ethnic, displayFamily: InstrumentDisplayFamily.Ethnic, visualFamily: InstrumentVisualFamily.Strings },
  { program: 111, name: 'Shanai', family: InstrumentFamily.Ethnic, displayFamily: InstrumentDisplayFamily.Ethnic, visualFamily: InstrumentVisualFamily.Ethnic },
  { program: 112, name: 'Tinkle Bell', family: InstrumentFamily.Percussive, displayFamily: InstrumentDisplayFamily.Percussion, visualFamily: InstrumentVisualFamily.Percussion },
  { program: 113, name: 'Agogo', family: InstrumentFamily.Percussive, displayFamily: InstrumentDisplayFamily.Percussion, visualFamily: InstrumentVisualFamily.Percussion },
  { program: 114, name: 'Steel Drums', family: InstrumentFamily.Percussive, displayFamily: InstrumentDisplayFamily.Percussion, visualFamily: InstrumentVisualFamily.Percussion },
  { program: 115, name: 'Woodblock', family: InstrumentFamily.Percussive, displayFamily: InstrumentDisplayFamily.Percussion, visualFamily: InstrumentVisualFamily.Percussion },
  { program: 116, name: 'Taiko Drum', family: InstrumentFamily.Percussive, displayFamily: InstrumentDisplayFamily.Percussion, visualFamily: InstrumentVisualFamily.Percussion },
  { program: 117, name: 'Melodic Tom', family: InstrumentFamily.Percussive, displayFamily: InstrumentDisplayFamily.Percussion, visualFamily: InstrumentVisualFamily.Percussion },
  { program: 118, name: 'Synth Drum', family: InstrumentFamily.Percussive, displayFamily: InstrumentDisplayFamily.Percussion, visualFamily: InstrumentVisualFamily.Percussion },
  { program: 119, name: 'Reverse Cymbal', family: InstrumentFamily.Percussive, displayFamily: InstrumentDisplayFamily.Percussion, visualFamily: InstrumentVisualFamily.Percussion },
  { program: 120, name: 'Guitar Fret Noise', family: InstrumentFamily.SoundEffects, displayFamily: InstrumentDisplayFamily.SoundEffects, visualFamily: InstrumentVisualFamily.Guitar },
  { program: 121, name: 'Breath Noise', family: InstrumentFamily.SoundEffects, displayFamily: InstrumentDisplayFamily.SoundEffects, visualFamily: InstrumentVisualFamily.SoundEffects },
  { program: 122, name: 'Seashore', family: InstrumentFamily.SoundEffects, displayFamily: InstrumentDisplayFamily.SoundEffects, visualFamily: InstrumentVisualFamily.SoundEffects },
  { program: 123, name: 'Bird Tweet', family: InstrumentFamily.SoundEffects, displayFamily: InstrumentDisplayFamily.SoundEffects, visualFamily: InstrumentVisualFamily.SoundEffects },
  { program: 124, name: 'Telephone Ring', family: InstrumentFamily.SoundEffects, displayFamily: InstrumentDisplayFamily.SoundEffects, visualFamily: InstrumentVisualFamily.SoundEffects },
  { program: 125, name: 'Helicopter', family: InstrumentFamily.SoundEffects, displayFamily: InstrumentDisplayFamily.SoundEffects, visualFamily: InstrumentVisualFamily.SoundEffects },
  { program: 126, name: 'Applause', family: InstrumentFamily.SoundEffects, displayFamily: InstrumentDisplayFamily.SoundEffects, visualFamily: InstrumentVisualFamily.SoundEffects },
  { program: 127, name: 'Gunshot', family: InstrumentFamily.SoundEffects, displayFamily: InstrumentDisplayFamily.SoundEffects, visualFamily: InstrumentVisualFamily.SoundEffects },
]

const DISPLAY_INSTRUMENT_FAMILIES = [
  InstrumentDisplayFamily.Piano,
  InstrumentDisplayFamily.ChromaticPercussion,
  InstrumentDisplayFamily.Organ,
  InstrumentDisplayFamily.Guitar,
  InstrumentDisplayFamily.Bass,
  InstrumentDisplayFamily.Strings,
  InstrumentDisplayFamily.Ensemble,
  InstrumentDisplayFamily.Brass,
  InstrumentDisplayFamily.Reed,
  InstrumentDisplayFamily.Pipe,
  InstrumentDisplayFamily.Vocal,
  InstrumentDisplayFamily.SynthLead,
  InstrumentDisplayFamily.SynthPad,
  InstrumentDisplayFamily.SynthEffects,
  InstrumentDisplayFamily.Ethnic,
  InstrumentDisplayFamily.Percussion,
  InstrumentDisplayFamily.SoundEffects,
] as const


export function getInstrumentByProgram(program: number | undefined): InstrumentOption {
  return GM_INSTRUMENTS[program ?? DEFAULT_INSTRUMENT_PROGRAM] ?? GM_INSTRUMENTS[DEFAULT_INSTRUMENT_PROGRAM]
}






export function getInstrumentImageUrl(program: number): string {
  return `/instruments/${program}.png`
}

export function getInstrumentVisualFamily(instrument: InstrumentOption): InstrumentVisualFamily {
  return instrument.visualFamily
}

export function getInstrumentDisplayFamily(instrument: InstrumentOption): InstrumentDisplayFamily {
  return instrument.displayFamily
}

function sortInstrumentGroupItems(items: InstrumentOption[]): InstrumentOption[] {
  return [...items].sort((a, b) => a.program - b.program)
}

export const GM_INSTRUMENT_GROUPS: InstrumentGroup[] = DISPLAY_INSTRUMENT_FAMILIES
  .map(family => ({
    family,
    items: sortInstrumentGroupItems(GM_INSTRUMENTS.filter(instrument => instrument.displayFamily === family)),
  }))
  .filter(group => group.items.length > 0)

