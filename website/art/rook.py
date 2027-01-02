"""Run in a factory-startup background Blender process, never a live scene."""
import bpy
from math import cos, sin, pi, radians
from pathlib import Path
from mathutils import Vector

if not bpy.app.background:
    raise RuntimeError("Use blender --background --factory-startup")
bpy.ops.wm.read_factory_settings(use_empty=True)
scene = bpy.context.scene
root = Path(__file__).resolve().parents[1]
out = root / "public"
tau = 2*pi

def metal(name, color, shine, glow=0):
    m = bpy.data.materials.new(name)
    m.use_nodes = True
    p = m.node_tree.nodes.get("Principled BSDF")
    p.inputs["Base Color"].default_value = (*color, 1)
    p.inputs["Metallic"].default_value = .84 if not glow else .1
    p.inputs["Roughness"].default_value = shine
    if glow:
        p.inputs["Emission Color"].default_value = (*color, 1)
        p.inputs["Emission Strength"].default_value = glow
    return m

black = metal("Obsidian", (.044,.057,.08), .29)
steel = metal("Titanium", (.27,.31,.38), .24)
case = metal("Gunmetal", (.105,.13,.17), .34)
dark = metal("Recess", (.009,.014,.02), .4)
ice = metal("Ion", (.22,.68,1), .16, 4)
parts = {}
for name, offset in dict(Base=-1.25,Core=-.64,SessionBand=-.1,FactorRing=.32,
                         IdentityRing=.84,Shell=1.38,Crown=1.94).items():
    obj = bpy.data.objects.new(name, None)
    scene.collection.objects.link(obj)
    obj["lift"] = offset
    parts[name] = obj

def band(name, z, h, r, mat, top=None, count=1, fill=1, edge=.009, start=0, inner=None):
    # Machine a ring of tapered annular sectors from a single shared profile.
    steps = max(1, 96//count)
    vs, fs = [], []
    top = top or r
    inside = inner if inner is not None else min(r,top)*.74
    for k in range(count):
        first = len(vs)
        for j in range(steps+1):
            a = tau * (k + fill*j/steps) / count + start
            for rad, level in [(inside,z),(r,z),(top,z+h),(inside,z+h)]:
                vs.append((rad*cos(a),rad*sin(a),level))
            if j:
                b = first+4*j
                for i in range(4):
                    n=(i+1)%4
                    fs.append((b-4+i,b+i,b+n,b-4+n))
        if fill<1:
            fs += [tuple(first+i for i in range(4)),tuple(first+steps*4+i for i in reversed(range(4)))]
    mesh=bpy.data.meshes.new(name+" lathe")
    mesh.from_pydata(vs,[],fs)
    obj=bpy.data.objects.new(name+" detail",mesh)
    scene.collection.objects.link(obj)
    obj.parent=parts[name]
    mesh.materials.append(mat)
    bpy.context.view_layer.objects.active=obj
    if fill==1:
        bpy.ops.object.mode_set(mode='EDIT')
        bpy.ops.mesh.select_all(action='SELECT')
        bpy.ops.mesh.remove_doubles(threshold=.00001)
        bpy.ops.object.mode_set(mode='OBJECT')
    if edge:
        bevel=obj.modifiers.new('Machined edges','BEVEL')
        bevel.width=edge
        bevel.segments=2 if count<=12 else 1
        bevel.limit_method='ANGLE'
        bevel.angle_limit=.32
        bevel.harden_normals=True
    return obj

band('Base',-1.85,.12,1.16,black,1.21,edge=.025)
band('Base',-1.73,.035,1.22,steel)
band('Base',-1.695,.1,1.21,dark)
band('Base',-1.67,.045,1.225,case,count=64,fill=.66,edge=0)
band('Base',-1.595,.245,1.2,case,.99,12,.984,.016)
band('Base',-1.35,.05,.99,steel)
band('Base',-1.3,.075,.94,black)
band('Base',-1.24,.013,.944,ice,edge=0)
band('Core',-1.22,.22,.98,black,.8,edge=.025)
band('Core',-1,.39,.79,case,.695,16,.975)
band('Core',-.61,.05,.7,steel)
band('Core',-.56,.75,.42,dark)
band('Core',-.56,.72,.438,ice,count=24,fill=.45,edge=0)
band('SessionBand',-.56,.24,.695,black,.65)
band('SessionBand',-.52,.024,.708,steel,count=48,fill=.35,edge=0)
band('SessionBand',-.36,.015,.66,ice,edge=0)
band('FactorRing',-.32,.29,.65,case,.648,12,.97)
band('FactorRing',-.1,.02,.65,steel,count=6,fill=.7,edge=0)
band('IdentityRing',-.03,.28,.648,black,.68)
band('IdentityRing',.11,.045,.678,ice,count=12,fill=.22,edge=0)
band('IdentityRing',.2,.05,.69,steel)
band('Shell',.25,.41,.68,case,.83,12,.972,.014)
band('Shell',.66,.075,.84,black)
band('Shell',.735,.04,.87,steel)
band('Shell',.775,.19,.88,black,1.12,edge=.02)
band('Shell',.965,.05,1.13,steel)
band('Shell',1.015,.07,1.105,dark)
band('Shell',1.045,.018,1.11,ice,edge=0)
band('Crown',1.085,.23,1.15,case,1.17,edge=.018)
band('Crown',1.14,.08,1.165,black,1.175,48,.78,edge=.004)
band('Crown',1.315,.035,1.185,steel)
band('Crown',1.35,.49,1.18,case,1.19,8,.665,.028,inner=.79)
band('Crown',1.84,.045,1.18,steel,1.16,8,.665,.009,inner=.8)
band('Crown',1.355,.018,.79,ice,edge=0)
band('Crown',1.18,.075,.78,black,inner=.05)
band('Crown',1.26,.024,.53,steel)
band('Crown',1.29,.012,.4,ice,edge=0)
# Save editable modifiers and clean group pivots. Web export bakes bevels.
bpy.ops.export_scene.gltf(filepath=str(out/'rook.glb'),export_format='GLB',
    export_apply=True,export_extras=True,export_yup=True)
def point(obj, where):
    obj.location=where
    obj.rotation_euler=(-Vector(where)).to_track_quat('-Z','Y').to_euler()
for loc,power,width,color in [
    ((-4,2,4),1150,3,(.52,.8,1)),((4,1,1),870,2,(.54,.76,1)),
    ((-3,-4,5),540,4,(.85,.92,1)),((3,-5,-2),150,2,(.48,.62,.85))]:
    bpy.ops.object.light_add(type='AREA')
    light=bpy.context.object
    point(light,loc)
    light.data.energy=power
    light.data.color=color
    light.data.size=width
scene.world=bpy.data.worlds.new("Void")
scene.world.color=(.058,.069,.09)
bpy.ops.object.camera_add()
cam=scene.camera=bpy.context.object
point(cam,(2.8,-10,2.65))
cam.data.type='ORTHO'
scene.render.engine='CYCLES'
scene.cycles.samples=6
scene.cycles.use_denoising=True
scene.render.film_transparent=True
scene.render.image_settings.file_format='WEBP'
scene.render.image_settings.color_mode='RGBA'
scene.render.image_settings.quality=92
scene.render.resolution_percentage=100
scene.view_settings.view_transform='AgX'
bpy.context.preferences.filepaths.save_version=0
def render(name,x,y,scale):
    scene.render.resolution_x=x
    scene.render.resolution_y=y
    cam.data.ortho_scale=scale
    scene.render.filepath=str(out/(name+'.webp'))
    bpy.ops.render.render(write_still=True)
render('portrait',540,800,4.5)
render('orbital',1000,1440,4.5)
bpy.ops.wm.save_as_mainfile(filepath=str(root/'art/rook.blend'))
for obj in parts.values():
    obj.location.z=obj['lift']-.345
render('exploded',540,1200,7.9)
