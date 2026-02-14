import struct
import json
import os

def inspect_glb(file_path):
    if not os.path.exists(file_path):
        print(f"Error: File not found: {file_path}")
        return

    try:
        with open(file_path, 'rb') as f:
            # Header: magic (4), version (4), length (4)
            header = f.read(12)
            if len(header) < 12:
                print('Error: Header too short')
                return
            magic, version, length = struct.unpack('<4sII', header)
            if magic != b'glTF':
                print('Error: Not a GLB file')
                return
            
            # Chunk 0: length (4), type (4), data
            chunk0_header = f.read(8)
            if len(chunk0_header) < 8:
                print('Error: Chunk 0 header too short')
                return
            chunk_length, chunk_type = struct.unpack('<II', chunk0_header)
            if chunk_type != 0x4E4F534a: # JSON
                print('Error: Chunk 0 is not JSON')
                return
            
            json_data = f.read(chunk_length).decode('utf-8')
            data = json.loads(json_data)
            
            print('--- Nodes ---')
            if 'nodes' in data:
                for i, node in enumerate(data['nodes']):
                    name = node.get('name', f'Node_{i}')
                    print(f'{i}: {name}')
            
            print('\n--- Meshes ---')
            if 'meshes' in data:
                for i, mesh in enumerate(data['meshes']):
                    name = mesh.get('name', f'Mesh_{i}')
                    print(f'{i}: {name}')

            print('\n--- Animations ---')
            if 'animations' in data:
                for i, anim in enumerate(data['animations']):
                    name = anim.get('name', f'Anim_{i}')
                    print(f'{i}: {name}')

            print('\n--- Materials ---')
            if 'materials' in data:
                for i, mat in enumerate(data['materials']):
                    name = mat.get('name', f'Material_{i}')
                    print(f'{i}: {name}')

    except Exception as e:
        print(f'Error: {e}')

if __name__ == "__main__":
    import sys
    path = sys.argv[1] if len(sys.argv) > 1 else r"c:\Users\BIT\Documents\github\tesla_sim\frontend\public\models\realistic_trees_collection.glb"
    inspect_glb(path)
