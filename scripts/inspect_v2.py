import struct
import json
import os
import sys

def inspect_glb(file_path):
    if not os.path.exists(file_path):
        print(f"Error: File not found: {file_path}")
        return

    try:
        with open(file_path, 'rb') as f:
            header = f.read(12)
            magic, version, length = struct.unpack('<4sII', header)
            chunk0_header = f.read(8)
            chunk_length, chunk_type = struct.unpack('<II', chunk0_header)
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

    except Exception as e:
        print(f'Error: {e}')

if __name__ == "__main__":
    path = r"c:\Users\BIT\Documents\github\tesla_sim\frontend\public\models\realistic_trees_collection.glb"
    inspect_glb(path)
