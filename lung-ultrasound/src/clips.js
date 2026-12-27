// real clips: de-identified recordings under Creative Commons licenses (see credits under the player)
export const CC={'CC BY 2.0':'https://creativecommons.org/licenses/by/2.0/','CC BY 4.0':'https://creativecommons.org/licenses/by/4.0/','CC BY-SA 3.0':'https://creativecommons.org/licenses/by-sa/3.0/','CC BY-SA 4.0':'https://creativecommons.org/licenses/by-sa/4.0/'};
const RC=(src,cap,author,source,file,lic)=>({src,cap,author,source,lic,licUrl:CC[lic],page:'https://commons.wikimedia.org/wiki/File:'+encodeURIComponent(file.replace(/ /g,'_'))});
const PC=(src,cap,author,source,doi,lic)=>({src,cap,author,source,lic,licUrl:CC[lic],page:'https://doi.org/'+doi});
const GAR11=['L. Gargani','Cardiovasc Ultrasound 2011;9:6','10.1186/1476-7120-9-6','CC BY 2.0'];
const H7N9=['N.W. Tsai, C.W. Ngai, K.L. Mok, J.W. Tsung','Crit Ultrasound J 2014;6:6','10.1186/2036-7902-6-6','CC BY 4.0'];
const GAR14=['L. Gargani, G. Volpicelli','Cardiovasc Ultrasound 2014;12:25','10.1186/1476-7120-12-25','CC BY 4.0'];
export const REAL={
 normal:[PC('clips/normal-1.mp4','Phased-array probe: bright pleural line with repeating horizontal A-lines',...GAR11),
   PC('clips/normal-2.mp4','Linear probe: sliding pleural line with A-lines below',...H7N9),
   PC('clips/normal-3.mp4','Curtain sign: aerated lung sliding down over the spleen at the left costophrenic angle',...GAR14)],
 blines:[PC('clips/blines-1.mp4','Multiple B-lines arising from the pleural line and moving with sliding',...GAR11),
   PC('clips/blines-2.mp4','B-lines, phased-array probe',...GAR14),
   PC('clips/blines-3.mp4','Linear probe: several B-lines erasing the A-lines',...H7N9)],
 white:[PC('clips/white-1.mp4','Confluent B-lines (white lung) under a thickened pleural line',...H7N9)],
 ards:[PC('clips/ards-1.mp4','Irregular, fragmented pleural line with small subpleural defects and B-lines (H7N9 respiratory failure)',...H7N9),
   PC('clips/ards-2.mp4','Thickened, irregular pleura with non-homogeneous B-lines and spared areas',...H7N9)],
 shred:[PC('clips/shred-1.mp4','Subpleural consolidation with an irregular deep border and bright air bronchograms',...H7N9)],
 consol:[PC('clips/consol-1.mp4','Lung consolidation with dynamic air bronchograms',...H7N9)],
 eff:[RC('clips/effusion-1.mp4','Compressed lung moving within an anechoic pleural effusion','Frank Ackermann','Wikimedia Commons','LungandEffusion.ogv','CC BY-SA 3.0')],
};

export const CLIP_FILES=Object.values(REAL).flat().map(r=>r.src);
