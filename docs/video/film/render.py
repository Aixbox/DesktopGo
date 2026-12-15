"""Render one range, or join the four parts with the music bus and encode delivery copies."""
import subprocess as sub,sys,time
import imageio_ffmpeg
import studio as s
from scenes import draw

ff=[imageio_ffmpeg.get_ffmpeg_exe(),'-loglevel','error','-y']
cuts=[0,19,42,60,80]
mix=s.MIX
mix.mkdir(parents=True,exist_ok=True)
master=s.DEST/'DesktopGo-Brand-Film-4K.mp4'
hd=s.DEST/'DesktopGo-Brand-Film-1080p.mp4'
enc=['-c:v','h264_nvenc','-preset','p6','-tune','hq','-rc','vbr','-cq','16','-b:v','0','-spatial-aq','1','-g','60','-bf','3','-pix_fmt','yuv420p','-color_primaries','bt709','-colorspace','bt709','-color_trc','bt709']
def render(idx):
    w,h=3840,2160;s.init(w,h);buf=s.np.empty((h,w,4),dtype='uint8');start=time.monotonic()
    a,b=cuts[idx:idx+2];print('Render',a,b,s.gpu.info['GL_RENDERER'],flush=True)
    cmd=ff+['-f','rawvideo','-video_size',f'{w}x{h}','-pixel_format','bgra','-framerate','30','-i','pipe:0','-vf','scale=out_color_matrix=bt709:out_range=tv']+enc+[str(mix/f'part{idx}.mp4')]
    with sub.Popen(cmd,stdin=sub.PIPE) as proc:
        try:
            for i in range(a*30,b*30):
                draw(i/30);assert s.c.getSaveCount()==1;s.output(buf);proc.stdin.write(buf)
                if i%150==0:print(i//30,'s;',round(time.monotonic()-start,2),'elapsed',flush=True)
        finally:proc.stdin.close()
        if proc.wait():raise RuntimeError('Encoding failed')
    print('Done',round(time.monotonic()-start,2),'s',flush=True)
def deliver():
    (mix/'parts.txt').write_text(''.join(f"file 'part{j}.mp4'\n" for j in range(4)),encoding='utf-8')
    meta=['-metadata','title=DesktopGo · 重新想象你的桌面','-metadata','artist=DesktopGo','-movflags','+faststart']
    sub.run(ff+['-f','concat','-safe','0','-i',str(mix/'parts.txt'),'-i',str(mix/'mix.wav'),'-c:v','copy','-c:a','aac','-b:a','320k','-af','volume=1.35dB,alimiter=limit=0.85:level=0:latency=1','-t','80']+meta+[str(master)],check=True)
    sub.run(ff+['-i',str(master),'-vf','scale=1920:1080:flags=lanczos','-c:a','copy']+enc+['-cq','19']+meta+[str(hd)],check=True)
if __name__=='__main__':
    for item in sys.argv[1:] or ['0','1','2','3','join']:
        if item=='join':deliver()
        else:render(int(item))
