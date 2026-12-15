from launcher import *
from timing import AI_KEYS, SEARCH_KEYS

def background(t,dim=.32):
    z=1.09+.042*sin(t*.31)
    with zoom(960+27*sin(.3*t),540+12*cos(.23*t),z):pic('folds',0,0,W,H)
    box(0,0,W,H,'06071a',dim)
def vignette(a=.6):
    grad(0,0,W,320,'020411',dark,a,0);grad(0,725,W,355,dark,'030417',0,a)
def caption(t,a,b,txt,y=968,size=50):
    p=gate(t,a,b,.48)
    if p>0:
        grad(0,y-181,W,230,'030515','030515',0,.86*p);box(0,y+49,W,220,'030515',.86*p)
        reveal(t,a,b,960,y,txt,size,'b',speed=.032)
def poster(t,filled=False,ring=1,heading=1):
    # 1920 x 1080 artwork space. Centre of the disk in the commissioned seascape.
    pic('tide' if filled else 'blue',0,0,W,H)
    grad(0,0,890,H,'061230','061230',.44,0,axis=1)
    if heading:
        text(169,438,'潮 汐',178,white,'s',a=.95*heading)
        text(182,513,'T I D E S',43,white,'ser',a=heading,track=12)
        ln(182,566,462,566,white,.6*heading,1.5)
        text(183,615,'A SEA STUDY     /     NO. 01',17,white,'e',a=.9*heading,track=2)
    if ring>0:
        with layer(1364,496,1,3*t):
            for j in range(44):
                a=j*2*pi/44;b=a+.073
                ln(80*cos(a),80*sin(a),80*cos(b),80*sin(b),white,ring*.92,2.15)
def editor(t,filled=False,ring=1):
    box(0,0,W,H,'1b1c23');box(0,0,W,63,'292a32');box(0,64,80,1016,'26272e');box(1606,64,314,1016,'25262d')
    text(33,42,'文件       编辑       图像       图层       选择       视图       窗口',21,'d8d8dd');icon('tides',810,32,35);text(973,41,'潮汐海报    /    RGB   8 位',20,'c4c5cd','r','c')
    for j in range(12):
        with layer(40,128+j*71,1,j*7):
            if j==0:poly([(-10,-14),(-8,14),(-2,6),(11,4)],white)
            elif j%4==1:box(-12,-12,24,24,white,.8,3,2)
            elif j%4==2:circle(0,0,11,white,.8,2)
            elif j%4==3:ln(-9,10,10,-9,white,.8,3);ln(-9,10,-11,14,white,.8,5)
            else:poly([(-10,0),(0,-12),(11,0),(0,12)],white,.8,2)
    box(119,153,1440,810,'000000',.6);text(1640,119,'图层',24,white,'b');text(1640,179,'正常                    100%',19,'d8d9ee');ln(1612,203,1915,203,white,.1)
    for i,lab in enumerate(['辅助圆','海报文字','落日照片','海面']):
        y=251+i*82
        if i==2 and not filled:continue
        if i==(2 if filled else 0):box(1614,y-33,296,68,white,.106,9)
        if i or ring:
            circle(1644,y,8,'c7c8ce',.9,1.8);circle(1644,y,3,'c7c8ce')
        if i<2:box(1672,y-19,54,38,'484952',1,3);text(1699,y+7,'O' if not i else 'T',21,white,'ser','c')
        else:pic('blue' if i==3 else 'tide',1672,y-19,54,38)
        text(1750,y+7,lab,20)
    with layer(119,153,.75):poster(t,filled,ring)
def project_intro(t):
    # Pull out from the artwork to show the three places the designer needs.
    background(t,.76)
    pull=ez(t,.16,1.34)
    gather=ez(t,3.24,3.98)
    for side,delay in [(-1,.46),(1,.64)]:
        enter=fast(t,delay,delay+.99)
        if enter<=0:continue
        spread=enter*(1-gather)
        with layer(960+side*634*spread,590+side*67*spread+95*(1-enter),
                   .8+.2*spread,side*6*spread,a=enter*(1-gather)):
            shadow(-205,-150,410,352,30,39,.65)
            glass(-205,-176,410,352,28,'1e2034',.98)
            text(-164,-113,'创作工具' if side<0 else '摄影原片',32,white,'b')
            ln(-205,-83,205,-83,white,.12)
            if side<0:
                for j,k in enumerate(('photoshop','premierepro','aftereffects','lr')):
                    icon(k,-94+(j%2)*149,-15+(j//2)*115,80)
            else:
                for j in range(2):
                    y=-19+110*j
                    pic('tide' if j else 'blue',-126,y-36,111,72,r=7)
                    text(5,y-2,'潮汐_海面',24,white,'b')
                    text(5,y+29,f'0{j+1}.jpg',21,'b2b8d3','en')
    # A single, persistent project mark links the draft, the grid, and the final logo.
    with layer(960,540+73*pull-22*gather,(1-.57*pull)*(1-.79*gather),a=1-sm(t,3.52,3.92)):
        shadow(-960,-635,1920,1240,55,58,.68)
        glass(-962,-715,1924,1257,59,'191b2d',1)
        icon('tides',-838,-626,98)
        text(-748,-601,'潮汐海报',71,white,'b')
        for j in range(3):circle(761+j*49,-628,9,white,.47)
        with layer(-960,-540):
            clip(0,-80,W,H+80,56)
            poster(t,ring=0)
    reveal(t,.67,3.78,960,228,'做一张海报，要翻多少地方？',79,'b',speed=.037)
    if t>3.42:
        p=gate(t,3.42,4,.22)
        with layer(960,591,1,a=p):
            glow(0,0,384,'9064fc',.36);icon('tides',0,0,124+33*p)
    box(0,0,W,H,'040711',1-sm(t,0,.28)+sm(t,3.81,4))

def opening(t):
    if t<4:project_intro(t)
    elif t<8:
        p=sm(t,4,7.83);z=mix(1.25,1.045,p)+.64*ez(t,7.52,8)
        with zoom(mix(814,973,p)+280*ez(t,7.52,8),551,z):
            pic('keys',0,0,W,H);glow(394,655,392,'8867ff',.48*gate(t,5.7,6.72,.21));glow(1592,624,582,'9f79ff',.53*sm(t,7.36,7.61))
        grad(0,0,W,525,'02020b','02020b',.84,0)
        reveal(t,4.12,7.67,960,215,'工具、工程、素材，一个入口。',74,'b',speed=.035)
        p=gate(t,5.52,7.99,.26)
        with layer(960,906+28*(1-p),.95+.05*p,a=p):
            for x,w,lab,q in [(-208,154,'Ctrl',5.85),(41,202,'空格',7.49)]:
                push=sm(t,q-.1,q+.04);box(x,-51+push*5,w,92,lav,.23+.63*push,20);box(x,-51+push*5,w,92,white,.68,20,2)
                text(x+w/2,10+push*5,lab,40,ink if push>.7 else white,'e' if lab=='Ctrl' else 'b','c')
            text(-7,9,'+',39,white,'en','c')
        box(0,0,W,H,'030410',1-sm(t,4,4.32));glow(1400,550,1750,'e1ceff',sm(t,7.74,8))

def opening_product(t):
    background(t,.48);v=1-ez(t,8.15,11.21);j=ez(t,10.64,11.98)*(1-ez(t,13.04,14.25))
    # Oblique planes align as the camera pulls back. The focus travels to the AI button.
    ai=ez(t,13.1,14.43);z=.985+1.05*v-.282*j+.23*ai
    with zoom(710-178*v+196*ai,430+37*v-77*ai,z,960+334*j,540+72*v,.98*v,-11*v):
        with layer(-118*v,-87*v):shadow(0,17,1420,860,40,30);base()
        with layer(130*v,-85*v):topbar()
        with layer(136*v,134*v):lower()
        for i,k in enumerate(orig):
            x,y=spot(i);p=1-ez(t,8.09+.033*i,10.41+.03*i)
            cell(k,x+166*p*(i%3-1),y+(i%4-1.5)*116*p,1+p*(i%4)*.3,(-1)**i*p*16,1-v)
        x,y=curve(t,[(12.63,1086,431),(13.81,1350,54)])
        cursor(x,y,t,13.93,1,sm(t,12.7,13.28))
    if j>.005:
        with layer(90-38*(1-j),0,a=j):
            pic('logo',0,349,108);text(0,578,'DesktopGo',99,white,'eb');text(5,659,'你的 Windows 启动台',47,'e2ddff','r')
    glow(1370,450,1700,'eedbff',.92*sm(t,8.32,8))

def ai_scene(t):
    if t<14.45:opening_product(t)
    else:
        background(t,.52)
        with zoom(906,353,1.215):window(orig)
    p=fast(t,13.97,14.81)*(1-ez(t,18.54,19));box(0,0,W,H,'080a17',.78*p)
    phrase='修图、剪辑各一组，潮汐海报单独放。';n=len(phrase)-sum(t<s for s in AI_KEYS)
    msg=phrase[:n];q=fast(t,18.31,18.74)
    with layer(960+460*(1-p),540-220*(1-p),(.78+.22*p)*(1.1+.16*sm(t,14.7,18.24)),a=p):
        shadow(-545,-281,1090,626,36,45,.66);glass(-545,-312,1090,625,36,'181927',1)
        pic('logo',-511,-282,32);text(-465,-256,'AI 智能整理',23,white,'b');ln(403,-266,425,-266,white,.64,2)
        for s in [-1,1]:ln(484-9,-266-s*9,484+9,-266+s*9,white,.72,2)
        ln(-545,-225,545,-225,white,.112)
        with layer(a=1-q):
            text(0,-69,'想怎么整理图标？',46,white,'b','c');text(0,-9,'选择预设或输入要求开始整理',24,'adaec3','r','c')
        glass(-488,55,976,203,27,'2a2b3d',1);box(-488,55,976,203,'ae9aff',.61,27,1.65)
        text(-444,126-244*q,msg,35,white,'r');xx=-441+width(msg,35)
        if t<18.31:ln(xx,91,xx,131,lav,.8+.2*sin(10*t),2.4)
        text(-440,221,'整理',23,lav,'b');circle(423,198,35,'c3adff');ln(423,186,423,211,ink,1,3.4);poly([(411,198),(423,185),(435,198)],ink,1,3.4,False)
        for i in range(3):circle(-430+i*19,-25,4+sin(16*t-i),lav,q)
        x,y=curve(t,[(17.34,100,261),(18.18,419,194)]);cursor(x,y,t,18.33,.97,gate(t,17.4,18.8,.24))

def draw(t):
    box(0,0,W,H,dark)
    if t<8:opening(t)
    elif t<14:opening_product(t)
    elif t<19:ai_scene(t)
    elif t<42:arrange(t)
    elif t<60:search_scene(t)
    else:finish(t)

def arrange(t):
    if t>=39.25:
        with zoom(960,540,1.01+.035*sm(t,39.25,42)):
            editor(t,ring=sm(t,39.42,40.06))
            cx,cy=curve(t,[(39.25,934,783),(39.98,1142,525),(40.63,1142,525),(41.28,1233,649)])
            cursor(cx,cy,alpha=gate(t,39.26,41.36,.38))
        caption(t,39.27,41.93,'那张落日照，存哪儿了？',y=979,size=53)
        keys(t,41.1,42.76);return
    background(t,.45)
    x,y,z,tilt=curve(t,[(19,906,353,1.215,0),(19.95,710,430,1.04,0),(21.75,710,430,1.09,0),
        (23.41,816,144,1.99,.04),(24,816,144,1.99,.04),(25.17,605,406,1.18,0),
        (26.47,431,254,1.76,-.18),(27.38,710,424,1.52,0),(29.15,710,424,1.64,0),
        (30.41,877,377,2.68,-.25),(31.33,875,383,2.81,-.23),(32.06,784,408,2.69,-.17),
        (33.4,528,312,2.53,.15),(34.94,318,246,2.13,.045),(36.35,308,261,2.11,0),
        (37.25,610,420,1.23,0),(38.72,655,415,1.19,0),(39.25,710,430,1.09,0)])
    op=ez(t,38.72,39.25)
    with zoom(x,y,z*(1-.13*op),960,540,tilt):
        shadow(0,27,1420,860,42,40,.61);base();lower();pre=sm(t,19.14,19.57)*sm(t,24.43,24.01)
        topbar(pre,active=23.46<t<24.15)
        if t<30:
            groups(t);folder(t)
            xy=curve(t,[(22.01,516,350),(23.59,965,55),(24.36,965,55),(26.32,327,195),(26.65,327,195),(27.58,815,465),(28.96,1033,420),(29.27,1033,420),(30.63,910,367)])
            cursor(*xy,t,23.98 if t<25 else 26.58 if t<28.3 else 29.2,.87,sm(t,21.67,22.21))
        else:
            a,b=drag(t)
            if t<30.7:a,b=curve(t,[(29.27,1033,420),(30.63,910,367)])
            elif t>35.98:a,b=curve(t,[(35.98,131,193),(36.69,206,256),(37.25,206,256),(38.48,133,194)])
            cursor(a,b,t,30.76 if t<34 else 35.97 if t<37 else 38.72,.92,1-op)
    caption(t,19.65,22.78,'先让 AI 整理工具。');caption(t,22.88,25.66,'看过布局，再决定。')
    caption(t,33.34,38.46,'把《潮汐》放在最顺手的位置。')
    if op>0:
        # Grow the document from its actual top-left grid cell instead of cutting to a new scene.
        with layer(mix(336,960,op),mix(276,540,op),.07+.94*op,a=sm(op,0,.24)):
            clip(-960,-540,1920,1080,134*(1-op))
            with layer(-960,-540):editor(t,ring=0)

def keys(t,a,b):
    p=gate(t,a,b,.31)
    if p<.002:return
    with layer(960,867+26*(1-p),1,a=p):
        for x,w,s,d in [(-177,130,'Ctrl',0),(23,159,'空格',.54)]:
            q=sm(t,a+.25+d,a+.41+d);glass(x,-39+q*4,w,80,19,'181829',1);box(x,-39+q*4,w,80,'c4b6ff',.9*q,19);text(x+w/2,13+q*4,s,34,'18172d' if q>.6 else white,'e' if s=='Ctrl' else 'b','c')
        text(-12,12,'+',32,white,'e','c')

def results(t,query):
    q=fast(t,45.29,45.96);p=fast(t,48.45,48.95)
    with layer(0,48*(1-q),a=q):
        shadow(28,120,1364,708,30,22);glass(28,109,1364,710,29,'1a1b2b',1)
        box(55,133,205,50,lav,.13,13);text(73,166,'Everything 搜索',22,lav,'b');text(291,166,'图标库搜索',21,'cccbda')
        text(1295,166,'隐藏预览',20,'c1bfd1','r','r');box(1319,143,28,24,white,.81,5,1.7);ln(1333,143,1333,166,white,.81,1.7)
        ln(28,204,1392,204,white,.1);ln(633,204,633,819,white,.1);text(72,251,'名称',19,'a9aabd');text(567,251,'大小',19,'a9aabd','r','r')
        box(51,275+109*p,560,100,'8474ec',.21,17);box(51,298+109*p,5,53,'c2acff',1,3)
        for i in range(2):
            y=325+i*109;sel=p if i else 1-p
            pic('blue' if not i else 'tide',80,y-28,78,56,r=6)
            text(178,y-3,'潮汐_海面_0'+str(i+1)+'.jpg',24,white,'b');text(178,y+29,'D:\\Studio\\潮汐\\摄影原片',17,'a7a8be');text(576,y+7,['4.2 MB','5.6 MB'][i],19,'cccce4','en','r')
        text(76,779,'2 个结果',18,'acacc2')
        text(671,261,['潮汐_海面_01.jpg','潮汐_海面_02.jpg'][int(t>=48.53)],23,white,'b')
        pic('blue',671,294,682,383.625,r=12);pic('tide',671,294,682,383.625,p,12)
        text(671,735,'3840 × 2160   ·   JPEG',20,'b7b8cd','en')
        text(1353,735,'图片预览',19,'babace','r','r')

def search_scene(t,short=False):
    if t<53.47:
        p=fast(t,42,42.68)
        background(t,.61)
        if p<1:
            with layer(a=1-p):
                with zoom(960,540,1.045):editor(t)
        x,y,z=curve(t,[(42,710,430,.99),(42.96,710,430,1.03),(44.14,710,135,1.78),(45.35,710,135,1.78),(46.21,710,422,1.095),(48.46,710,422,1.15),(50,778,459,1.3),(51.87,825,470,1.41),(53.46,1012,485.81,1.94)])
        with zoom(x,y,z*(.87+.13*p)):
            with layer(a=p):
                shadow(0,20,1420,860,42,36,.52);base();lower();still()
                keyword='潮汐_海面'[:sum(t>=at for at in SEARCH_KEYS)]
                topbar(query=keyword,caret=43.6<t<45.89)
                if t>=45.29:results(t,keyword)
                x1,y1=curve(t,[(42.45,982,368),(43.58,468,54)])
                cursor(x1,y1,t,43.6,.85,gate(t,42.46,44.31,.31))
        keys(t,41.1,42.76)
        if not short:caption(t,44,47.88,'用 Everything 找到海报原片。')
        caption(t,49.1,52.48,'就是这张。')
        if t>53.3:
            v=fast(t,53.3,53.47)
            with zoom(960,540,.68+.32*v):pic('tide',0,0,W,H,v)
    elif t<54.59:
        with zoom(1364,496,1+.046*sm(t,53.47,54.59),1364,496):pic('tide',0,0,W,H)
    elif t<56.38:
        q=fast(t,54.59,55.28);r=ez(t,55,55.62)
        editor(t,t>=55.61,1-sm(t,56.26,56.38))
        if t<55.61:
            with layer(mix(0,119,r),mix(0,153,r),1-.25*r):
                poster(t,True,0,q)
                if t>54.8:
                    box(1,1,1918,1078,lav,q,0,3)
                    for i in (0,1,2):
                        for j in (0,1,2):
                            if (i,j)!=(1,1):box(i*959-7,j*539-7,16,16,white,q)
        x,y=curve(t,[(54.69,1221,559),(55.6,1140,525),(56.24,1643,248)])
        cursor(x,y,t,55.61 if t<56 else 56.34,1,q)
    else:
        q=ez(t,56.38,57.41);z=1+q/3
        with zoom(mix(960,839,q),mix(540,558,q),z):
            if t<57.41:editor(t,True,0)
            else:
                with layer(119,153,.75):
                    with zoom(1364,496,1+.041*sm(t,57.41,60),1364,496):poster(t,True,0)
        grad(0,0,W,H,dark,'0a0718',0,.15);box(0,0,W,H,'080918',sm(t,59.61,60))

def presets(t):
    p=sm(t,61.17,61.89);q=sm(t,63.29,63.93)
    shadow(0,16,1420,860,40,32,.7);base()
    if p:base('coast',p,.39)
    if q:base('stars',q,.49)
    lower();still();topbar(open_tile=t>=65.96)
    if t<61.9:
        a=1-ez(t,61.17,61.9);box(-800,-800,3000,2600,'080915',.59*a)
        with layer(710,404+108*(1-a),1.06-.1*a,a=a):
            shadow(-443,-174,886,350,31,30,.6);glass(-443,-174,886,350,31,'1c1c2c',1)
            text(-393,-107,'外观预设',31,white,'b')
            for j,(key,name) in enumerate([('folds','原有外观'),('coast','海岸薄雾'),('stars','星夜篝火')]):
                x=274*(j-1);pic(key,x-119,-62,238,140,r=14)
                if j==int(t>60.97):box(x-124,-67,248,150,'c6b6ff',1,18,3)
                text(x,126,name,23,white,'r','c')
            x,y=curve(t,[(60,-202,118),(60.94,23,35)])
            cursor(x,y,t,60.99,.95)
    if 64.67<t<67:
        x,y=curve(t,[(64.67,940,402),(65.8,1291,57)])
        if t>65.22:
            glass(1161,100,226,49,12,'181825',1);text(1274,132,'开启桌面磁贴模式' if t<65.96 else '退出桌面磁贴模式',20,white,'r','c')
        cursor(x,y,t,65.96,.88,gate(t,64.67,67,.36))
def night(t):
    box(0,0,W,H,'080915');glow(960,485,935,'514083',.25);glow(990,300,465,'57458b',.105)
def logo_stage(t):
    # Start with the four actual cell centres, then interpolate into logo.svg's 512-unit drawing.
    v=ez(t,71.65,73.57);p=ez(t,71.83,72.95);fill=sm(t,72.42,73.2);bind=sm(t,73.33,73.8)
    cx=mix(960,627,ez(t,73.34,74.45));cy=mix(540,420,ez(t,73.14,74.41));size=mix(1100,148,v)
    if bind<1:
        with layer(cx,cy,size/512,angle=7*sin(pi*v),a=1-bind):
            glow(0,0,370,'7e69fb',.19*fill);box(-256,-256,512,512,'484864',fill,112);box(-242,-242,484,484,'252543',fill,99)
            for idx,i in enumerate([0,1,7,8]):
                x=(-1 if idx%2==0 else 1)*mix(111,90,p);y=(-1 if idx<2 else 1)*mix(102,89,p);w=mix(103,128,p);q=sm(t,71.8+idx*.091,72.7+idx*.091)
                with layer(x,y,1+.12*sin(pi*q),angle=(5 if idx%2 else -5)*sin(pi*q)):
                    if q<1:
                        with layer(a=1-q):icon(final[i],0,0,w)
                    if not idx:box(-w/2,-w/2,w,w,'7463b3',q,32)
                    box(-w/2+6.5,-w/2+6.5,w-13,w-13,'aaaaaf' if idx else 'a78bfa',q,26,13)
    pic('logo',cx-size/2,cy-size/2,size,a=bind)
    r=fast(t,74,74.98)
    if r>0:
        text(748+38*(1-r),458,'DesktopGo',116,white,'eb',a=r)
        reveal(t,74.43,81,960,629,'重新想象你的桌面。',62,'r',speed=.062)
        a=sm(t,74.82,75.55);text(960,855,'Windows 10 / 11     ·     开源下载',28,'c8c3db','r','c',a)
        text(960,916,'github.com/Aixbox/DesktopGo',34,'ded7ff','e','c',a)

def finish(t):
    night(t)
    if t<71.86:
        flat=sm(t,66,66.94);m=ez(t,69.8,71.65);dis=sm(t,70.51,71.72)
        x,y,z,rot=curve(t,[(60,710,417,1.42,0),(61.08,710,417,1.48,0),(62.06,710,430,1.034,-2.2),(63.26,710,430,1.074,-1.38),(64.55,710,430,1.04,1.31),(65.81,1011,234,1.67,0),(66.94,710,430,.85,0)])
        ax,ay=curve(t,[(67.45,960,540),(68,960,540),(68.95,1167,463),(69.85,1167,463),(71.65,960,540)])
        if dis<1:
            with layer(a=1-dis):
                background(t,.58-.43*flat)
                if flat:taskbar()
                with zoom(mix(x,227.5,m),mix(y,281.5,m),mix(z,2.475,m),ax,ay,0,rot):
                    presets(t)
                    if 67.15<t<69.78:
                        cursor(185,52,t,68,.99,gate(t,67.15,69.78))
        if dis>0:
            with zoom(mix(x,227.5,m),mix(y,281.5,m),mix(z,2.475,m),ax,ay):
                for i in [0,1,7,8]:
                    with layer(a=dis):icon(final[i],*spot(i),90)
        caption(t,61.48,64.91,'换个心情。');caption(t,66.63,69.98,'也可以，留在桌面。')
        box(0,0,W,H,'080918',1-sm(t,60,60.42))
    else:logo_stage(t)
